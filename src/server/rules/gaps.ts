import { isLive } from './fact.ts';
import { A_DAY_AND_A_BIT, AWAY_AFTER, CATCH_UP, LONG_GAP } from './limits.ts';
import { isOverdue, type Network } from './network.ts';
import { after, between } from './time.ts';
import { isReport, type Watched } from './watch.ts';
import type { Gap, World } from './world.ts';

/** When pulse itself was the reason. These become one when they touch. */
const OWN_REASONS: ReadonlySet<Gap['reason']> = new Set(['stopped', 'cut-off', 'restored']);
export const isOwn = ({ reason }: Pick<Gap, 'reason'>): boolean => OWN_REASONS.has(reason);

/** Whether facts can be missing for good. A restored database lost those since its dump. */
export const isLong = ({ from, until, reason }: Omit<Gap, 'id'>): boolean =>
  reason !== 'server-silent' && (reason === 'restored' || between(from, until) > LONG_GAP);

/** What a gap is called, in the state of what it excuses and in the problem about it. */
export const nameOf = <Reason extends Gap['reason']>({ reason }: { reason: Reason }) =>
  NAMES[reason];
const NAMES = {
  stopped: 'pulse-was-away',
  'cut-off': 'pulse-was-cut-off',
  restored: 'pulse-was-restored',
  'nothing-arrived': 'nothing-arrived',
  'server-silent': 'server-was-silent',
} as const satisfies Record<Gap['reason'], string>;

/**
 * The times without facts that ended just now. That of one server is not here: its next
 * report tells of that.
 */
export function endedGaps(world: World, watched: Watched[], network: Network): Omit<Gap, 'id'>[] {
  const { now, self, open } = world;
  const ended: Omit<Gap, 'id'>[] = [];
  const add = (from: Date, reason: Gap['reason']) =>
    ended.push({ from, until: now, reason, server: null });

  if (self.lastRoundAt && between(self.lastRoundAt, now) > AWAY_AFTER) {
    add(self.lastRoundAt, 'stopped');
  }
  if (self.cutOffSince && !network.cutOffSince) add(self.cutOffSince, 'cut-off');

  const reports = watched.filter((one) => isReport(one) && one.signal !== null);
  const nothingArrived = open.find(({ key }) => key === 'nothing-arrives');
  // While pulse is cut off that problem stays open, and it would end every round again.
  if (nothingArrived && !network.cutOffSince && reports.some((report) => !isOverdue(report, now))) {
    add(nothingArrived.since, 'nothing-arrived');
  }
  return ended;
}

/**
 * The gap in which the fact that did not come may have been lost, or is still on its
 * way. The longest one counts, because that excuses for longer.
 */
export function excuseFor({ name, server, due }: Watched, gaps: Gap[], now: Date): Gap | undefined {
  const isExcused = (gap: Gap) => {
    // What was due before that was judged before that. Otherwise one that starts again
    // every few minutes would excuse everything for ever.
    if (due === null || due < gap.from || due > after(gap.until, CATCH_UP)) return false;
    // A server that falls silent twice is not excused by the first time.
    if (gap.server !== null && (gap.server !== server || isLive(name.type))) return false;
    // What comes every minute is not missing for good, whatever else is.
    const patience = isLong(gap) && !isLive(name.type) ? A_DAY_AND_A_BIT : CATCH_UP;
    return now <= after(gap.until, patience);
  };
  const [found] = gaps
    .filter(isExcused)
    .sort((one, other) => Number(isLong(other)) - Number(isLong(one)));
  return found;
}

/**
 * The restore that may have lost a newer fact of something that need not come on time,
 * such as a deploy. Nothing else would ever say that what is known of it is old.
 */
export function lostBy({ signal, due }: Watched, gaps: Gap[], now: Date): Gap | undefined {
  if (!signal || due) return undefined;
  return gaps.find(
    (gap) =>
      gap.reason === 'restored' &&
      signal.receivedAt <= gap.from &&
      now <= after(gap.until, A_DAY_AND_A_BIT),
  );
}
