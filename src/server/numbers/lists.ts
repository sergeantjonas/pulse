import type { Series } from './prometheus.ts';

export type List = (number | null)[];
/** The answers to one question, by the labels that name a row. */
export type Found = Map<string, List>;

/** No name has a NUL in it. */
export const nameOf = (...parts: string[]): string => parts.join('\0');

export const byLabels = (series: Series[], labels: string[]): Found =>
  new Map(
    series.map((one) => [nameOf(...labels.map((label) => one.labels[label] ?? '')), one.values]),
  );

type Change = (value: number) => number | null;

/** A list of this length, also when there is not one number. */
export const write = (list: List | undefined, count: number, change: Change): List =>
  list ? list.map((value) => writeOne(value, change)) : new Array(count).fill(null);
export const writeOne = (value: number | null | undefined, change: Change) =>
  value === null || value === undefined ? null : change(value);

/** What a graph can show, in a third of the room. */
export const short: Change = (value) => Number(value.toPrecision(3));
/** For a disk: with three figures, one that grows by half a GB a day would stand still. */
export const lessShort: Change = (value) => Number(value.toPrecision(4));
/** Never outside of it, as the clocks of a processor can say by a hair. */
export const asShare: Change = (value) => short(Math.min(1, Math.max(0, value)));
export const asMs: Change = (seconds) => short(seconds * 1000);
/** Nothing, when nobody knows how many cores there are. */
export const shareOf =
  (cores: number | null | undefined): Change =>
  (value) =>
    cores ? asShare(value / cores) : null;

export const momentOf = (seconds: number | null | undefined): string | null =>
  typeof seconds === 'number' ? new Date(Math.round(seconds * 1000)).toISOString() : null;
