import type { Status } from '../../contract/status.ts';
import type { outages, sites } from '../db/schema.ts';
import type { Page } from '../lists.ts';
import { HISTORY, MOST_OUTAGES } from './limits.ts';
import type { Place } from './places.ts';
import { both, join, type Span, without } from './spans.ts';
import type { Seen } from './visibility.ts';

/** What is known of one site. */
export type Past = Seen &
  typeof sites.$inferSelect & { place: Place; outages: (typeof outages.$inferSelect)[] };
/** All but the moment at which it is sent. */
export type Answer = Omit<Status, 'now'>;
export type Answers = {
  /** For everyone: only what is public, by the names of the page. */
  page: Answer;
  /** For the owner: every site by its own address. */
  all: Answer;
};

type Input = {
  now: Date;
  checkedAt: Date;
  page: Page;
  pasts: Past[];
  /** When pulse saw no site at all. */
  holes: Span[];
};
/** A site, or some that are one line. */
type Line = Pick<Status['sites'][number], 'name' | 'address' | 'group' | 'state'> & {
  since: number;
  watchedFrom: number;
  outages: Span[];
};

/** The sites come in the order in which the page shows them. */
export function makeAnswers({ now, checkedAt, page, pasts, holes }: Input): Answers {
  const start = now.getTime() - HISTORY;
  const lines = pasts.map((past) => ({ past, line: lineOf(past, page, start, holes) }));
  const answer = (some: Line[]): Answer => ({
    checkedAt: checkedAt.toISOString(),
    groups: page.groups,
    sites: some.map(write),
    gaps: holes.map(writeSpan),
  });

  const open = lines.filter(({ past }) => past.place.isPublic);
  const nameOf = ({ past }: (typeof lines)[number]) => past.place.page?.name;
  const written = new Set<string>();
  const shown = open.flatMap((one): Line[] => {
    const name = nameOf(one);
    if (name === undefined) return [one.line];
    if (written.has(name)) return [];
    written.add(name);
    const its = open.filter((other) => nameOf(other) === name).map(({ line }) => line);
    return [together(name, its, holes)];
  });
  return { page: answer(shown), all: answer(lines.map(({ line }) => line)) };
}

function lineOf(past: Past, { groups }: Page, start: number, holes: Span[]): Line {
  const { address, place, state, firstCheckedAt, backAt } = past;
  // An older version of pulse can leave one that lasted into a time that nobody saw.
  const spans = without(
    join(
      past.outages.map(({ from, until }) => ({
        from: from.getTime(),
        until: until?.getTime() ?? Infinity,
      })),
    ),
    holes,
  );
  const watchedFrom = Math.max(firstCheckedAt.getTime(), start);
  const last = spans.at(-1);
  const since = {
    up: last && backAt ? backAt.getTime() : watchedFrom,
    // It can have failed since before a time that nobody saw.
    down: last?.from ?? past.since.getTime(),
    unknown: past.since.getTime(),
  };
  return {
    name: address,
    address,
    group: place.page?.group ?? groups[0].id,
    state,
    since: since[state],
    watchedFrom,
    outages: spans,
  };
}

/** Down while all of them are, and up while one is. */
function together(name: string, lines: [Line, ...Line[]] | Line[], holes: Span[]): Line {
  const outages = lines.map((line) => line.outages).reduce(both);
  const watchedFrom = Math.max(...lines.map((line) => line.watchedFrom));
  const common = { name, address: null, group: lines[0]?.group ?? '', watchedFrom, outages };
  if (lines.some(({ state }) => state === 'up')) {
    const last = outages.at(-1);
    if (!last) return { ...common, state: 'up', since: watchedFrom };
    // It can have ended because nobody saw it any more.
    const hole = holes.find(({ from, until }) => from <= last.until && last.until < until);
    return { ...common, state: 'up', since: hole?.until ?? last.until };
  }
  const isDown = lines.every(({ state }) => state === 'down');
  const since = Math.max(...lines.map((line) => line.since));
  return { ...common, state: isDown ? 'down' : 'unknown', since };
}

/** Field by field: nothing else checks what everyone gets to read. */
function write({
  name,
  address,
  group,
  state,
  since,
  watchedFrom,
  outages,
}: Line): Status['sites'][number] {
  const kept = outages.slice(-MOST_OUTAGES);
  // What was before the oldest that is left out is not known to whoever reads this.
  const from = kept.length < outages.length ? (kept[0]?.from ?? watchedFrom) : watchedFrom;
  return {
    name,
    address,
    group,
    state,
    since: iso(since),
    watchedFrom: iso(from),
    outages: kept.map(writeSpan),
  };
}

const iso = (moment: number) => new Date(moment).toISOString();
const writeSpan = ({ from, until }: Span) => ({
  from: iso(from),
  until: until === Infinity ? null : iso(until),
});
