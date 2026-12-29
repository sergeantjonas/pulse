type Kept = { until: number; found: Promise<unknown> };

/**
 * Gives what was found before for a while, and asks only once for who comes at the same time.
 * What failed is not kept.
 */
export function makeKeeper(now: () => Date) {
  const kept = new Map<string, Kept>();
  return function keep<T>(name: string, ms: number, find: () => Promise<T>): Promise<T> {
    const time = now().getTime();
    for (const [old, { until }] of kept) if (until <= time) kept.delete(old);
    const known = kept.get(name);
    // The same name always has the same kind of answer.
    if (known) return known.found as Promise<T>;
    const found = find();
    const one = { until: time + ms, found };
    kept.set(name, one);
    found.catch(() => {
      if (kept.get(name) === one) kept.delete(name);
    });
    return found;
  };
}
export type Keep = ReturnType<typeof makeKeeper>;
