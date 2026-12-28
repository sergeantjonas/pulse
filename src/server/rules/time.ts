export const SECOND = 1_000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export const after = (moment: Date, ms: number): Date => new Date(moment.getTime() + ms);
export const between = (from: Date, until: Date): number => until.getTime() - from.getTime();
export const earliest = (...moments: Date[]): Date =>
  new Date(Math.min(...moments.map((moment) => moment.getTime())));
export const latest = (...moments: Date[]): Date =>
  new Date(Math.max(...moments.map((moment) => moment.getTime())));
