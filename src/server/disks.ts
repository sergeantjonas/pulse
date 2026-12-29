import { and, asc, eq, gte } from 'drizzle-orm';
import { happenedAt } from './db/happened-at.ts';
import type { Transaction } from './db/open.ts';
import { facts } from './db/schema.ts';
import { reportOf } from './read-data.ts';
import { keep } from './record.ts';
import { DAYS_BACK, fullOn, judgeDisk, levelOf, tellDisk, WHOLE_DISK } from './rules/disks.ts';
import { DISK, OWN_SOURCE } from './rules/fact.ts';
import { nameOf } from './rules/gaps.ts';
import { isOverdue } from './rules/network.ts';
import { after, DAY, dayNumberOf } from './rules/time.ts';
import { isReport, type Watched } from './rules/watch.ts';
import type { World } from './rules/world.ts';

/**
 * Looks at the disk of each server that reports, and keeps what it found as a fact of pulse
 * itself: with the first report of each day, and when a problem begins, gets worse or ends. The
 * first ones of the last days are what the rule compares with. Says whether it kept something.
 *
 * In the transaction of the round, which has the lock already. Between those facts it only
 * asks the database something while a disk is a problem.
 */
export async function followDisks(
  tx: Transaction,
  { lists, now, signals }: World,
  watched: Watched[],
): Promise<boolean> {
  const today = dayNumberOf(now);
  let hasNew = false;
  for (const report of watched.filter((one) => isReport(one) && !isOverdue(one, now))) {
    const disk = report.signal && reportOf(report.signal).disk;
    const subject = report.name.subject;
    if (!disk || subject === null) continue;
    const before = signals.find(
      (one) => one.source === OWN_SOURCE && one.type === DISK && one.subject === subject,
    );
    const isNewDay = !before || dayNumberOf(before.time) !== today;
    const isOpen = before?.outcome === 'failed';
    const { keepsFree, thenIt } = lists.disks[subject] ?? WHOLE_DISK;
    const [size, used] = [disk.total, disk.total - disk.free];
    const limit = size - keepsFree;
    const input = { used, size, limit, isOpen, isNewDay };
    // Only with a problem or on a new day does the pace count.
    const isQuiet = !isOpen && !isNewDay && !judgeDisk({ ...input, past: [] }).isOpen;
    // After a restore of pulse, say it again.
    const isDoubted = before?.why === nameOf({ reason: 'restored' });
    if (isQuiet && !isDoubted) continue;

    const judged = judgeDisk({ ...input, past: await readPast(tx, subject, now) });
    const isWorse =
      isOpen && levelOf(input) > levelOf(before.data as Record<'used' | 'size' | 'limit', number>);
    if (!isNewDay && !isDoubted && !isWorse && judged.isOpen === isOpen) continue;
    const { perDay } = judged;
    await keep(tx, lists, {
      source: OWN_SOURCE,
      id: `disk/${subject}/${now.toISOString()}`,
      type: DISK,
      subject,
      time: now,
      receivedAt: now,
      outcome: judged.isOpen ? 'failed' : 'ok',
      text: judged.isOpen ? tellDisk(judged, thenIt) : null,
      nextBefore: null,
      data: { used, size, limit, perDay, fullOn: fullOn(judged, now)?.toISOString() ?? null },
    });
    hasNew = true;
  }
  return hasNew;
}

/** What was used at the beginning of each of the last days, the oldest first. */
async function readPast(tx: Transaction, server: string, now: Date): Promise<(number | null)[]> {
  const rows = await tx
    .select({ time: facts.time, data: facts.data })
    .from(facts)
    .where(
      and(
        eq(facts.source, OWN_SOURCE),
        eq(facts.type, DISK),
        eq(facts.subject, server),
        gte(happenedAt(facts), after(now, -(DAYS_BACK + 2) * DAY)),
      ),
    )
    .orderBy(asc(happenedAt(facts)));
  const firsts = new Map<number, number>();
  for (const { time, data } of rows) {
    const day = dayNumberOf(time);
    if (!firsts.has(day)) firsts.set(day, data.used as number);
  }
  const today = dayNumberOf(now);
  return Array.from(
    { length: DAYS_BACK },
    (_, index) => firsts.get(today - DAYS_BACK + index) ?? null,
  );
}
