import { and, eq, inArray } from 'drizzle-orm';
import type { Db, Transaction } from './db/open.ts';
import { awaited, databases, facts, signals } from './db/schema.ts';
import { addGap } from './gaps.ts';
import { type Lists, ruleFor, senderOf } from './lists.ts';
import { backupsOf, dumpedAt, reportOf } from './read-data.ts';
import { dueOf, isLive, momentOf, saysFailed } from './rules/fact.ts';
import { earliest } from './rules/time.ts';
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
    const fact = { ...sent, receivedAt };
    const written = await tx
      .insert(facts)
      .values(fact)
      .onConflictDoNothing()
      .returning({ id: facts.id });
    if (written.length === 0) return { duplicate: true, lastRoundAt };

    const { source, type, subject } = fact;
    const isSame = and(
      eq(signals.source, source),
      eq(signals.type, type),
      eq(signals.subject, subject),
    );
    const [before] = await tx.select().from(signals).where(isSame);
    // One that waited at its sender can come in after a newer one.
    if (before && momentOf(fact) < momentOf(before)) return { duplicate: false, lastRoundAt };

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
    if (type === 'gg.vyoh.server') {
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
      await addGap(tx, { from, until: receivedAt, reason: 'restored' });
    }
    return { duplicate: false, lastRoundAt };
  });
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

/** Follows the names in a report. One that comes back later starts as a new one. */
async function keepDatabases(
  tx: Transaction,
  server: string,
  names: string[],
  firstNamedAt: Date,
): Promise<void> {
  const known = await tx.select().from(databases).where(eq(databases.server, server));
  const added = [...new Set(names)].filter((name) => !known.some((one) => one.name === name));
  const gone = known.map(({ name }) => name).filter((name) => !names.includes(name));
  if (added.length > 0) {
    await tx.insert(databases).values(added.map((name) => ({ server, name, firstNamedAt })));
  }
  if (gone.length > 0) {
    await tx
      .delete(databases)
      .where(and(eq(databases.server, server), inArray(databases.name, gone)));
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
