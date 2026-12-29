import { SECOND } from '../rules/time.ts';

export type Prometheus = {
  /** Its `query_range`, and nothing else of it. */
  address: string;
  key: string;
};

/** The moments that are looked at, in milliseconds: the first, the last, and what is between two. */
export type Moments = { first: number; last: number; step: number };
export type Series = {
  labels: Partial<Record<string, string>>;
  /** One for each moment. */
  values: (number | null)[];
};
/** One moment only. The step says nothing then, but Prometheus wants one. */
export function onlyAt(moment: Date): Moments {
  const at = moment.getTime();
  return { first: at, last: at, step: SECOND };
}
/** Asks one question, and throws when the answer does not come. */
export type Ask = (question: string, moments: Moments, stop: AbortSignal) => Promise<Series[]>;

/** As many as Prometheus itself works on. More would only wait there, with its own clock running. */
const AT_ONCE = 2;

/** Stops the start when it is wrong. A new version with it is then not live. */
export function readNumbersKey(env: NodeJS.ProcessEnv): string {
  const key = env.NUMBERS_KEY?.trim() ?? '';
  // Never what it is.
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('NUMBERS_KEY is not a key of 64 characters.');
  return key;
}

export function openPrometheus({ address, key }: Prometheus): Ask {
  const authorization = `Basic ${Buffer.from(`pulse:${key}`).toString('base64')}`;
  const inTurn = makeTurns(AT_ONCE);

  return (question, { first, last, step }, stop) =>
    inTurn(async () => {
      stop.throwIfAborted();
      const body = new URLSearchParams({
        query: question,
        start: `${first / SECOND}`,
        end: `${last / SECOND}`,
        step: `${step / SECOND}`,
      });
      const headers = { authorization };
      const options = { method: 'POST', headers, body, redirect: 'error', signal: stop } as const;
      const response = await fetch(address, options);
      const text = await response.text();
      if (!response.ok) throw new Error(`it answered ${response.status} ${text.slice(0, 200)}`);
      const { data } = JSON.parse(text) as Answer;
      const length = Math.round((last - first) / step) + 1;
      return data.result.map(({ metric, values }) => {
        const list = new Array<number | null>(length).fill(null);
        for (const [at, value] of values) {
          const number = Number(value);
          if (Number.isFinite(number)) list[Math.round((at * SECOND - first) / step)] = number;
        }
        return { labels: metric, values: list };
      });
    });
}

type Answer = {
  data: { result: { metric: Record<string, string>; values: [at: number, value: string][] }[] };
};

/** Lets so many run at the same time, and the others wait in the order in which they came. */
function makeTurns(most: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async function inTurn<T>(work: () => Promise<T>): Promise<T> {
    if (running >= most) await new Promise<void>((resolve) => waiting.push(resolve));
    else running += 1;
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      // Its place goes on to the next one.
      if (next) next();
      else running -= 1;
    }
  };
}
