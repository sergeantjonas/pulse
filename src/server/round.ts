import { and, eq, gte, isNotNull, isNull, lt } from 'drizzle-orm';
import type { Db, Transaction } from './db/open.ts';
import { isSignal, readSignals } from './db/read.ts';
import { awaited, databases, facts, gaps, messages, problems, self, signals } from './db/schema.ts';
import { followDisks } from './disks.ts';
import { addGap } from './gaps.ts';
import { keepHistory } from './history.ts';
import { type Lists, ruleFor, senderOf } from './lists.ts';
import { followMessages } from './messages/follow.ts';
import { noteWaiting } from './messages/waiting.ts';
import type { Board, Problem } from './rules/board.ts';
import { endedGaps } from './rules/gaps.ts';
import { judge, type Verdict } from './rules/judge.ts';
import { A_DAY_AND_A_BIT, KEPT_FOR } from './rules/limits.ts';
import { lookOutside } from './rules/network.ts';
import type { Answers } from './rules/status.ts';
import { after, HOUR } from './rules/time.ts';
import { watch } from './rules/watch.ts';
import { keyOf, type OpenProblem, type World } from './rules/world.ts';
import { lockSelf } from './self.ts';

/**
 * Works out what is wrong now, and keeps it. All of it in one transaction, in which
 * no fact can come in. Gives what there is to show of the sites.
 */
export async function doRound(db: Db, lists: Lists, now: Date): Promise<Answers | undefined> {
  const [world, verdict] = await db.transaction(async (tx) => {
    const row = await lockSelf(tx);
    await followList(tx, lists, now);
    const world: World = {
      now,
      lists,
      self: row,
      gaps: await readGaps(tx, now),
      ...(await readSignals(tx)),
      databases: await tx.select().from(databases),
      open: await tx.select().from(problems).where(isNull(problems.closedAt)),
    };

    // What ended just now counts in this round already.
    const watched = watch(world);
    const ended = endedGaps(world, watched, lookOutside(world, watched));
    for (const gap of ended) await addGap(tx, gap);
    if (ended.length > 0) world.gaps = await readGaps(tx, now);

    // What it finds counts in this round too.
    if (await followDisks(tx, world, watched)) Object.assign(world, await readSignals(tx));

    const verdict = judge(world);
    await keepStates(tx, verdict);
    await keepProblems(tx, world.open, verdict.board, now);
    await followMessages(tx, world);
    await noteWaiting(tx, lists, now);
    await tx
      .update(self)
      .set({ lastRoundAt: now, cutOffSince: verdict.network.cutOffSince })
      .where(eq(self.id, row.id));
    await forgetOld(tx, world, verdict);
    return [world, verdict] as const;
  });
  // Apart, so that a fault in it never keeps a problem from being told.
  return keepHistory(db, world, verdict);
}

/** Those that can still excuse something, and a bit more: then a problem about one is solved. */
const readGaps = (tx: Transaction, now: Date) =>
  tx
    .select()
    .from(gaps)
    .where(gte(gaps.until, after(now, -A_DAY_AND_A_BIT - HOUR)));

/**
 * Starts to wait for what is new on the list. What left it stays known for a while: a
 * version of before that sender can run for an hour, and then nothing may be forgotten.
 */
async function followList(tx: Transaction, lists: Lists, now: Date): Promise<void> {
  const known = await tx.select().from(awaited);
  for (const { source, types } of lists.senders) {
    for (const type of Object.keys(types)) {
      if (!types[type as keyof typeof types]?.nextBefore) continue;
      const before = known.find((one) => one.source === source && one.type === type);
      if (before && !before.leftAt) continue;
      const isBack = before?.leftAt && now <= after(before.leftAt, A_DAY_AND_A_BIT);
      const set = isBack ? { leftAt: null } : { leftAt: null, addedAt: now };
      await tx
        .insert(awaited)
        .values({ source, type, addedAt: now })
        .onConflictDoUpdate({ target: [awaited.source, awaited.type], set });
    }
  }
  for (const { source, type, leftAt } of known) {
    if (leftAt || ruleFor(senderOf(lists, source), type)?.nextBefore) continue;
    await tx
      .update(awaited)
      .set({ leftAt: now })
      .where(and(eq(awaited.source, source), eq(awaited.type, type)));
  }
}

/** Writes only what changed, so a quiet round writes one row. */
async function keepStates(tx: Transaction, { watched, states }: Verdict): Promise<void> {
  for (const one of watched) {
    const { state, since, why } = states.of(one);
    const { before, name } = one;
    const isSame =
      before.state === state && before.why === why && before.since?.getTime() === since.getTime();
    if (isSame) continue;
    const set = { state, since, why };
    if (name.subject === null) {
      await tx
        .update(awaited)
        .set(set)
        .where(and(eq(awaited.source, name.source), eq(awaited.type, name.type)));
    } else {
      await tx
        .update(signals)
        .set(set)
        .where(isSignal({ ...name, subject: name.subject }));
    }
  }
}

/** Opens what is new, follows what goes on, and closes what is over. */
async function keepProblems(
  tx: Transaction,
  open: OpenProblem[],
  board: Board,
  now: Date,
): Promise<void> {
  const ids = new Map(open.map(({ key, id }) => [key, id]));
  for (const [key, { opens, ...problem }] of board.problems) {
    const before = open.find((one) => one.key === key);
    if (before) {
      if (isSameProblem(before, problem)) continue;
      await tx.update(problems).set(problem).where(eq(problems.id, before.id));
    } else if (opens) {
      const [made] = await tx
        .insert(problems)
        .values({ key, ...problem, openedAt: now })
        .returning({ id: problems.id });
      if (made) ids.set(key, made.id);
    }
  }
  const taken = new Set([...board.problems.values()].flatMap(({ parts }) => parts.map(keyOf)));
  for (const { key, id, parts } of open) {
    if (board.problems.has(key)) continue;
    const whole = board.partOf.get(key);
    const partOf = whole === undefined ? undefined : ids.get(whole);
    // Its whole can still be waiting to open.
    if (whole !== undefined && partOf === undefined) continue;
    if (partOf === undefined && board.stay.has(key)) {
      const left = parts.filter(
        (part) => !taken.has(keyOf(part)) && !board.answering.has(keyOf(part)),
      );
      if (left.length < parts.length) {
        await tx.update(problems).set({ parts: left }).where(eq(problems.id, id));
      }
      continue;
    }
    const ending = partOf !== undefined ? 'part' : board.known.has(key) ? 'solved' : 'gone';
    await tx
      .update(problems)
      .set({ closedAt: now, ending, partOf: partOf ?? null })
      .where(eq(problems.id, id));
  }
}

function isSameProblem(before: OpenProblem, now: Omit<Problem, 'opens'>): boolean {
  return (
    before.kind === now.kind &&
    before.since.getTime() === now.since.getTime() &&
    // Postgres keeps the fields of an object in an order of its own.
    before.parts.map(keyOf).sort().join('\n') === now.parts.map(keyOf).sort().join('\n')
  );
}

async function forgetOld(
  tx: Transaction,
  { now, signals: all }: World,
  { watched }: Verdict,
): Promise<void> {
  const limit = after(now, -KEPT_FOR);
  await tx.delete(facts).where(lt(facts.receivedAt, limit));
  await tx.delete(gaps).where(lt(gaps.until, limit));
  await tx.delete(messages).where(and(isNull(messages.problemId), lt(messages.createdAt, limit)));
  // Its message goes with it.
  await tx.delete(problems).where(and(isNotNull(problems.closedAt), lt(problems.closedAt, limit)));
  // A project can go half a year without a deploy, so only what no longer counts goes.
  const keys = new Set(watched.map(({ key }) => key));
  for (const signal of all) {
    if (signal.receivedAt < limit && !keys.has(keyOf(signal))) {
      await tx.delete(signals).where(isSignal(signal));
    }
  }
}
