import { and, desc, eq, gt, inArray, isNull } from 'drizzle-orm';
import type { Db, Transaction } from './db/open.ts';
import { isSignal } from './db/read.ts';
import { awaited, databases, facts, gaps, messages, signals } from './db/schema.ts';
import { addGap } from './gaps.ts';
import { type Lists, ruleFor, senderOf } from './lists.ts';
import { rowOf, wordsOfGood } from './messages/words.ts';
import { backupsOf, dumpedAt, reportOf } from './read-data.ts';
import { dueOf, isLive, momentOf, saysFailed } from './rules/fact.ts';
import { A_DAY_AND_A_BIT, DOUBTFUL_AFTER } from './rules/limits.ts';
import { after, between, earliest } from './rules/time.ts';
import { lockSelf } from './self.ts';

export type NewFact = Omit<typeof facts.$inferSelect, 'receivedAt'>;
type SignalRow = typeof signals.$inferSelect;

/** Keeps a fact, and says when pulse last did a round. A double changes nothing. */
export async function record(
  db: Db,
  lists: Lists,
  sent: NewFact,
  receivedAt: Date,
): Promise<{ duplicate: boolean; lastRoundAt: Date | null }> {
  return db.transaction(async (tx) => {
    const { lastRoundAt } = await lockSelf(tx);
    return { duplicate: await keep(tx, lists, { ...sent, receivedAt }), lastRoundAt };
  });
}

/** Keeps facts that a round has to see all at once, or not yet. */
export async function recordTogether(
  db: Db,
  lists: Lists,
  sent: NewFact[],
  receivedAt: Date,
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockSelf(tx);
    for (const fact of sent) await keep(tx, lists, { ...fact, receivedAt });
  });
}

/** Says whether it was there already. Only for who has the lock, as a round has. */
export async function keep(
  tx: Transaction,
  lists: Lists,
  fact: NewFact & { receivedAt: Date },
): Promise<boolean> {
  const { receivedAt } = fact;
  const written = await tx
    .insert(facts)
    .values(fact)
    .onConflictDoNothing()
    .returning({ id: facts.id });
  const { source, type, subject } = fact;
  if (written.length === 0) {
    // Who sends its newest one again says that nothing came after it. That counts after
    // a restore, when pulse cannot know what it lost.
    if (!isLive(type)) {
      const isNewest = and(isSignal(fact), eq(signals.factId, fact.id));
      const known = await tx.update(signals).set({ receivedAt }).where(isNewest).returning();
      // It stays for as long as it is the newest, or half a year later it would be new.
      if (known.length > 0) {
        const isThis = and(eq(facts.source, source), eq(facts.id, fact.id));
        await tx.update(facts).set({ receivedAt }).where(isThis);
      }
    }
    return true;
  }

  const [before] = await tx.select().from(signals).where(isSignal(fact));
  // One that waited at its sender can come in after a newer one.
  if (before && !isLive(type) && momentOf(fact) < momentOf(before)) return false;

  const { id: factId, ...rest } = fact;
  const values = { ...rest, factId, ...follow(before, fact) };
  await tx
    .insert(signals)
    .values(values)
    .onConflictDoUpdate({
      target: [signals.source, signals.type, signals.subject],
      set: values,
    });
  if (before && isLive(type) && !before.isChange) {
    await tx.delete(facts).where(and(eq(facts.source, source), eq(facts.id, before.factId)));
  }

  // A round also does this. Here it is for a sender whose first fact comes before that.
  if (ruleFor(senderOf(lists, source), type)?.nextBefore) {
    await tx.insert(awaited).values({ source, type, addedAt: receivedAt }).onConflictDoNothing();
  }
  if (!isLive(type) && fact.outcome === 'ok') await tellGood(tx, lists, fact);
  if (type === 'gg.vyoh.server') {
    if (before) await noteSilence(tx, subject, before.receivedAt, receivedAt);
    await keepDatabases(tx, subject, reportOf(fact).databases, receivedAt);
  }
  if (type === 'gg.vyoh.backups') {
    const names = backupsOf(fact).databases.map(({ name }) => name);
    await noteBackup(tx, subject, names, momentOf(fact));
  }
  // Only from the server that pulse runs on: a gap excuses everyone.
  const isOwnRestore =
    type === 'gg.vyoh.restore' &&
    subject === lists.ownProject &&
    senderOf(lists, source)?.server === lists.ownServer;
  if (isOwnRestore && !saysFailed(fact)) {
    const from = earliest(dumpedAt(fact), receivedAt);
    await addGap(tx, { from, until: receivedAt, reason: 'restored', server: null });
  }
  return false;
}

/** Only when the table of messages has one for it. */
async function tellGood(tx: Transaction, lists: Lists, fact: NewFact & { receivedAt: Date }) {
  const words = wordsOfGood(fact, lists);
  if (rowOf(lists.messages, words.row).send === 'no') return;
  await tx.insert(messages).values({ ...words, createdAt: fact.receivedAt });
}

/** What a signal remembers of the facts before its newest one. */
function follow(before: SignalRow | undefined, fact: NewFact & { receivedAt: Date }) {
  const moment = momentOf(fact);
  const failed = saysFailed(fact);
  const due = before && dueOf(before);
  // After a gap nobody knows what happened in between, so it is no longer in a row.
  const goesOn = before !== undefined && before.failures > 0 && !(due && fact.receivedAt > due);
  return {
    lastOkAt: fact.outcome === 'ok' && !failed ? moment : (before?.lastOkAt ?? null),
    failures: failed ? (goesOn ? before.failures + 1 : 1) : 0,
    failingSince: failed ? (goesOn ? before.failingSince : moment) : null,
    isChange:
      before === undefined ||
      saysFailed(before) !== failed ||
      before.outcome !== fact.outcome ||
      before.state === 'late' ||
      before.state === 'unknown',
  };
}

/**
 * Follows the names in a report. One that is gone stays known for a while, so a single
 * report without it does not start its time without a backup again.
 */
async function keepDatabases(
  tx: Transaction,
  server: string,
  names: string[],
  receivedAt: Date,
): Promise<void> {
  const known = await tx.select().from(databases).where(eq(databases.server, server));
  const isCurrent = ({ leftAt }: (typeof known)[number]) =>
    leftAt === null || receivedAt <= after(leftAt, A_DAY_AND_A_BIT);
  const old = known.filter((one) => !isCurrent(one)).map(({ name }) => name);
  const back = known.filter((one) => one.leftAt && isCurrent(one) && names.includes(one.name));
  const added = [...new Set(names)].filter(
    (name) => !known.some((one) => one.name === name && isCurrent(one)),
  );
  const gone = known.filter((one) => !one.leftAt && !names.includes(one.name));
  const some = (list: string[]) => and(eq(databases.server, server), inArray(databases.name, list));
  if (old.length > 0) await tx.delete(databases).where(some(old));
  if (back.length > 0) {
    await tx
      .update(databases)
      .set({ leftAt: null })
      .where(some(back.map(({ name }) => name)));
  }
  if (added.length > 0) {
    await tx
      .insert(databases)
      .values(added.map((name) => ({ server, name, firstNamedAt: receivedAt })));
  }
  if (gone.length > 0) {
    await tx
      .update(databases)
      .set({ leftAt: receivedAt })
      .where(some(gone.map(({ name }) => name)));
  }
}

async function noteBackup(
  tx: Transaction,
  server: string,
  names: string[],
  lastBackupAt: Date,
): Promise<void> {
  if (names.length === 0) return;
  await tx
    .update(databases)
    .set({ lastBackupAt })
    .where(and(eq(databases.server, server), inArray(databases.name, names)));
}

/**
 * Notes that a server was away, also when that was too short to be called silent: its
 * sites went down with it. While pulse itself was away, that says nothing.
 */
async function noteSilence(
  tx: Transaction,
  server: string,
  lastHeard: Date,
  until: Date,
): Promise<void> {
  if (between(lastHeard, until) <= DOUBTFUL_AFTER) return;
  const [own] = await tx
    .select()
    .from(gaps)
    .where(and(isNull(gaps.server), gt(gaps.until, lastHeard)))
    .orderBy(desc(gaps.until))
    .limit(1);
  // It was heard until pulse left, and again right after pulse was back.
  const isExplained =
    own &&
    between(own.until, until) <= DOUBTFUL_AFTER &&
    between(lastHeard, own.from) <= DOUBTFUL_AFTER;
  if (isExplained) return;
  await addGap(tx, { from: lastHeard, until, reason: 'server-silent', server });
}
