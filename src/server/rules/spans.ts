/** A time in milliseconds. One that still lasts ends at Infinity. */
export type Span = { from: number; until: number };

/** In order and without overlap. Those that touch become one. */
export function join(spans: Span[]): Span[] {
  const joined: Span[] = [];
  for (const { from, until } of spans.toSorted((one, other) => one.from - other.from)) {
    const last = joined.at(-1);
    if (last && from <= last.until) last.until = Math.max(last.until, until);
    else if (until > from) joined.push({ from, until });
  }
  return joined;
}

/** What is left of the spans outside the holes. Both come from `join`. */
export const without = (spans: Span[], holes: Span[]): Span[] =>
  holes.reduce(
    (left, hole) =>
      left.flatMap(({ from, until }) =>
        [
          { from, until: Math.min(until, hole.from) },
          { from: Math.max(from, hole.until), until },
        ].filter((one) => one.until > one.from),
      ),
    spans,
  );

/** The times that are in both. Both come from `join`. */
export const both = (some: Span[], others: Span[]): Span[] =>
  some.flatMap((one) =>
    others.flatMap((other) => {
      const from = Math.max(one.from, other.from);
      const until = Math.min(one.until, other.until);
      return until > from ? [{ from, until }] : [];
    }),
  );
