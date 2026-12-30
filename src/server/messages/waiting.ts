import type { Db, Transaction } from '../db/open.ts';
import type { Lists } from '../lists.ts';
import { type Message, nextStep, readWork, setWaitsSince } from './tell.ts';

const MOST_TITLES = 10;

/**
 * Keeps since when each message waits for Discord. A round does this and not the part
 * that sends, so it is also known when that one hangs. A message that waits for its hours
 * does not count.
 */
export async function noteWaiting(tx: Transaction, lists: Lists, now: Date): Promise<void> {
  for (const message of await readWork(tx, now)) {
    const waits = nextStep(message, lists, now) !== undefined;
    if (waits !== (message.waitsSince !== null)) {
      await setWaitsSince(tx, message, waits ? now : null);
    }
  }
}

/** What waits for Discord now, with the oldest first. */
export async function lookAtWaiting(db: Db, lists: Lists, now: Date) {
  const work = await readWork(db, now);
  const sinceOf = ({ waitsSince }: Message) => waitsSince ?? now;
  const waiting = work
    .filter((message) => nextStep(message, lists, now))
    .sort((one, other) => sinceOf(one).getTime() - sinceOf(other).getTime());
  const [oldest] = waiting;
  if (!oldest) return null;
  return {
    since: sinceOf(oldest),
    count: waiting.length,
    // The title stays when a problem is over, so of such a change it would say the opposite.
    titles: waiting.slice(0, MOST_TITLES).map(({ text }) => text.split('\n')[0] ?? ''),
  };
}
