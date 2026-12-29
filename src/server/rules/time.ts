export const SECOND = 1_000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const inBrussels = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Brussels',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});
/** The day that it is in Brussels, as a number: that of the next day is one more. */
export function dayNumberOf(moment: Date): number {
  const parts = new Map(inBrussels.formatToParts(moment).map(({ type, value }) => [type, value]));
  const read = (type: Intl.DateTimeFormatPartTypes) => Number(parts.get(type));
  return Date.UTC(read('year'), read('month') - 1, read('day')) / DAY;
}

export const after = (moment: Date, ms: number): Date => new Date(moment.getTime() + ms);
export const between = (from: Date, until: Date): number => until.getTime() - from.getTime();
export const earliest = (...moments: Date[]): Date =>
  new Date(Math.min(...moments.map((moment) => moment.getTime())));
export const latest = (...moments: Date[]): Date =>
  new Date(Math.max(...moments.map((moment) => moment.getTime())));
