import type { Server } from '@vyoh/server';
import { and, eq, isNotNull, isNull, lte, ne, or } from 'drizzle-orm';
import type { Db, Transaction } from '../db/open.ts';
import { messages, self } from '../db/schema.ts';
import type { Lists } from '../lists.ts';
import { AWAY_AFTER } from '../rules/limits.ts';
import { after, between, MINUTE, SECOND } from '../rules/time.ts';
import type { Answer, Channel } from './discord.ts';
import { isWithin } from './times.ts';
import { rowOf } from './words.ts';

export type Message = typeof messages.$inferSelect;
type Set = Partial<typeof messages.$inferInsert>;

export const TIME_BETWEEN_TELLS = 5 * SECOND;
/** How long it waits when Discord is away: twice as long each time, up to the last. */
const FIRST_WAIT = 5 * SECOND;
const LONGEST_WAIT = MINUTE;
/** Before it tries one again that Discord refused. */
const WAIT_AFTER_REFUSAL = 5 * MINUTE;

/**
 * Makes the function that brings Discord up to what the last round left. What did not
 * arrive is still different the next time, so it is tried again without a list of its own.
 */
export function makeTeller(db: Db, lists: Lists, channel: Channel, log: Server['log']) {
  let quietUntil = new Date(0);
  let timesAway = 0;
  const refused = new Map<string, Date>();

  return async function tell(now: Date, stop?: AbortSignal): Promise<void> {
    if (now < quietUntil) return;
    const [row] = await db.select().from(self);
    // What an older round left can be over by now.
    if (!row?.lastRoundAt || between(row.lastRoundAt, now) > AWAY_AFTER) return;
    for (const message of await readWork(db, now)) {
      // A server that stops has a few seconds. What Discord took has to be kept in them.
      if (stop?.aborted) return;
      // Nothing else can be sure while pulse is cut off.
      if (row.cutOffSince && message.row !== 'cut-off') continue;
      const putOff = refused.get(message.id);
      if (putOff && now < putOff) continue;
      const step = nextStep(message, lists, now);
      if (!step) continue;

      const answer = await step.ask(channel);
      const about = { row: message.row, step: step.name };
      if (answer.kind === 'away') {
        const wait = Math.min(FIRST_WAIT * 2 ** timesAway, LONGEST_WAIT);
        quietUntil = after(now, answer.retryAfter ?? wait);
        // Only the first of a row is in the log.
        if (timesAway === 0) log.warn({ ...about, reason: answer.reason }, 'Discord is away');
        timesAway += 1;
        return;
      }
      if (timesAway > 0) log.info('Discord is back');
      timesAway = 0;
      if (answer.kind === 'refused') {
        refused.set(message.id, after(now, WAIT_AFTER_REFUSAL));
        // The owner saw this one, and Discord does answer. So it does not count as one that
        // cannot reach the owner: the next round starts its time again.
        if (step.name !== 'new') await setWaitsSince(db, message, null);
        log.error({ ...about, reason: answer.reason }, 'Discord refused a message');
        continue;
      }
      refused.delete(message.id);
      await db
        .update(messages)
        .set({
          ...step.done(answer),
          ...(step.name === 'new' && { toldAt: now }),
          waitsSince: null,
        })
        .where(eq(messages.id, message.id));
      if (step.name !== 'looked') log.info(about, 'told Discord');
    }
  };
}

/**
 * What differs from what Discord has, and what did in the last round. Those that nobody
 * saw yet come first.
 */
export async function readWork(db: Db | Transaction, now: Date): Promise<Message[]> {
  const work = await db
    .select()
    .from(messages)
    .where(
      or(
        and(isNull(messages.discordId), eq(messages.isOver, false)),
        and(isNotNull(messages.discordId), ne(messages.text, messages.sentText)),
        lte(messages.replaceAt, now),
        isNotNull(messages.replacedId),
        isNotNull(messages.waitsSince),
      ),
    )
    .orderBy(messages.createdAt);
  const isNew = ({ discordId }: Message) => Number(discordId === null);
  return work.sort((one, other) => isNew(other) - isNew(one));
}

type Step = {
  name: 'new' | 'changed' | 'removed' | 'looked';
  ask: (channel: Channel) => Promise<Answer>;
  /** What to keep once Discord did it, or no longer has the message. */
  done: (answer: Answer) => Set;
};

/** One at a time for each message. The rest follows the next time. */
export function nextStep(
  message: Message,
  { messages: table }: Lists,
  now: Date,
): Step | undefined {
  const { text, discordId, replacedId, replaceAt, isOver } = message;
  const { send, hours } = rowOf(table, message.row);
  const isDue = discordId === null || (replaceAt !== null && replaceAt <= now && !replacedId);
  if (isDue && !(isOver && discordId === null) && send !== 'no' && isWithin(hours, now)) {
    return {
      name: 'new',
      ask: (channel) => channel.post(text, send === 'mention'),
      done: (answer) => ({
        discordId: answer.kind === 'taken' ? (answer.id ?? null) : null,
        sentText: text,
        replaceAt: null,
        replacedId: discordId ?? replacedId,
      }),
    };
  }
  if (discordId !== null && text !== message.sentText) {
    return {
      name: 'changed',
      ask: (channel) => channel.change(discordId, text),
      // Someone removed it by hand. What is still open then needs a new one.
      done: ({ kind }) =>
        kind === 'missing' && !isOver
          ? { discordId: null, sentText: null, replaceAt: null }
          : { sentText: text },
    };
  }
  if (replacedId !== null) {
    return {
      name: 'removed',
      ask: (channel) => channel.remove(replacedId),
      done: () => ({ replacedId: null }),
    };
  }
  if (isOver && discordId === null && message.waitsSince !== null) {
    // It was over before Discord took it. Without this, only short problems would hide
    // that Discord takes nothing.
    return { name: 'looked', ask: (channel) => channel.look(), done: () => ({}) };
  }
  return undefined;
}

export const setWaitsSince = (db: Db | Transaction, { id }: Message, waitsSince: Date | null) =>
  db.update(messages).set({ waitsSince }).where(eq(messages.id, id));
