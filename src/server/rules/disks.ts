import type { Room } from '../lists.ts';
import { GB } from './limits.ts';
import type { Context } from './problems.ts';
import { DAY } from './time.ts';
import { isDisk, isReport } from './watch.ts';

const DAYS_TO_WARN = 14;
/** What is left, as a part of the whole disk. Two lines, so that it does not come and go. */
const LITTLE = 0.1;
const ENOUGH = 0.12;
/** How many days before today the rule looks at. */
export const DAYS_BACK = 7;
/** Further away than this, a date says nothing. */
const FAR_AWAY = 3650;

export const WHOLE_DISK: Room = { keepsFree: 0, thenIt: 'is full' };

type Input = {
  /** What was used at the beginning of each of the last days, today left out. Null is not known. */
  past: (number | null)[];
  /** What is used now. */
  used: number;
  size: number;
  limit: number;
  isOpen: boolean;
  /** A pace opens a problem once a day only. */
  isNewDay: boolean;
};
export type Judged = {
  isOpen: boolean;
  /** What is left until the limit. */
  room: number;
  /** Null while too few days are known. */
  perDay: number | null;
  /** Over how many days that is the average. */
  days: number;
};

/** Whether a disk fills up. One busy day is no reason, unless it leaves too little room. */
export function judgeDisk({ past, used, size, limit, isOpen, isNewDay }: Input): Judged {
  const room = Math.max(0, limit - used);
  const lasts = (pace: number) => (pace > 0 ? room / pace : Number.POSITIVE_INFINITY);
  const known = fillIn([...past, used]);
  const three = growth(known, 3);
  const seven = growth(known, 7);
  const pace = Math.max(0, calmMean(three), calmMean(seven));
  const isFast = lasts(pace) < DAYS_TO_WARN;
  const isNowOpen = isOpen
    ? room < size * ENOUGH || isFast || lasts(mean(three)) < DAYS_TO_WARN
    : room < size * LITTLE || (isNewDay && isFast);
  const days = mean(seven) > mean(three) ? 7 : 3;
  // The pace without the busiest day decides, but is too low to tell. Without a problem it is
  // the one to tell: with the other, a disk of which nobody warns would be full in days.
  const real = Math.max(0, mean(three), mean(seven));
  return { isOpen: isNowOpen, room, perDay: three && (isNowOpen ? real : pace), days };
}

/** How much came in on each of the last days, or null when that is not known. */
function growth(known: (number | null)[], days: number): number[] | null {
  const last = known.slice(-days - 1);
  if (last.length <= days) return null;
  const grown: number[] = [];
  for (const [index, one] of last.entries()) {
    const before = index === 0 ? one : last[index - 1];
    if (one === null || before === null || before === undefined) return null;
    if (index > 0) grown.push(one - before);
  }
  return grown;
}

/** One day that is missing lies on the line between its neighbours. */
const fillIn = (all: (number | null)[]) =>
  all.map((one, index) => {
    if (one !== null) return one;
    const [before, next] = [all[index - 1] ?? null, all[index + 1] ?? null];
    return before === null || next === null ? null : (before + next) / 2;
  });

const sum = (some: number[]) => some.reduce((all, one) => all + one, 0);
const mean = (some: number[] | null) => (some ? sum(some) / some.length : 0);
/** Without the busiest day. */
const calmMean = (some: number[] | null) =>
  some ? (sum(some) - Math.max(...some)) / (some.length - 1) : 0;

/** How bad it is, higher for worse. What was told before it got worse is not true any more. */
export function levelOf({ used, size, limit }: Pick<Input, 'used' | 'size' | 'limit'>): number {
  const room = limit - used;
  if (room <= 0) return 2;
  return room < size * LITTLE ? 1 : 0;
}

/** When nothing is left at this pace. Null when it does not grow, or that is years away. */
export function fullOn({ room, perDay }: Judged, now: Date): Date | null {
  if (!perDay || room / perDay > FAR_AWAY) return null;
  return new Date(now.getTime() + (room / perDay) * DAY);
}

/** What the message says of a disk that fills up. */
export function tellDisk({ room, perDay, days }: Judged, thenIt: string): string {
  if (room === 0) return `Nothing is left: it ${thenIt}.`;
  const left = showSize(room);
  const lasts = perDay ? room / perDay : Number.POSITIVE_INFINITY;
  if (!perDay || lasts >= DAYS_TO_WARN) return `Only ${left} is left until it ${thenIt}.`;
  const count = Math.max(1, Math.round(lasts));
  return `It grew ${showSize(perDay * days)} in ${days} days, and ${left} is left. At that pace it ${thenIt} in about ${count} ${count === 1 ? 'day' : 'days'}.`;
}

/** In units of 1024, as `df -h` on the server shows it. */
function showSize(bytes: number): string {
  const size = bytes / GB;
  if (size < 0.05) return 'less than 0.1 GB';
  return `${size < 9.95 ? size.toFixed(1).replace('.0', '') : Math.round(size)} GB`;
}

/** Each server has one disk, and a problem of its own. */
export function findDiskProblems({ watched, states, board }: Context): void {
  for (const one of watched.filter(isDisk)) {
    const key = `disk ${one.name.subject}`;
    const { state, since } = states.of(one);
    board.known.add(key);
    if (state === 'unknown') board.stay.add(key);
    if (state !== 'failed') continue;
    // Its deployer only says that a server failed when little of the disk is free. A clock that
    // is wrong is another matter.
    const report = watched.find((each) => isReport(each) && each.server === one.name.subject);
    const isSame =
      report?.signal?.outcome === 'failed' && board.problems.get(report.key)?.kind === 'failed';
    if (isSame) {
      board.problems.delete(report.key);
      board.partOf.set(report.key, key);
    }
    board.problems.set(key, {
      kind: 'disk-fills-up',
      subject: one.name.subject,
      server: one.name.subject,
      since,
      parts: isSame ? [one.name, report.name] : [one.name],
      opens: true,
    });
  }
}
