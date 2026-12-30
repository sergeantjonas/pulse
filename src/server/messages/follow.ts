import { and, desc, eq, gte, isNotNull, isNull } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Transaction } from '../db/open.ts';
import { messages, problems, self } from '../db/schema.ts';
import {
  COMES_BACK_WITHIN,
  JUST_NOW,
  TOLD_AGAIN_AFTER,
  WAITED_A_DAY,
  WAITS_TOO_LONG,
} from '../rules/limits.ts';
import { after, between } from '../rules/time.ts';
import type { World } from '../rules/world.ts';
import type { Hours } from './table.ts';
import { dayOf, isWithin } from './times.ts';
import { rowOf, wordsOf, wordsOfEnd, wordsOfReminder } from './words.ts';

type Problem = typeof problems.$inferSelect;
type Message = typeof messages.$inferSelect;
type Input = Pick<World, 'lists' | 'signals' | 'now' | 'self'>;

/**
 * Works out what Discord has to show, at the end of a round and in its transaction. So
 * a problem that opened has a message from then on, however short it lasts. This sends
 * nothing itself: that would make every fact wait for Discord.
 */
export async function followMessages(tx: Transaction, input: Input): Promise<void> {
  const open = await tx
    .select({ problem: problems, message: messages })
    .from(problems)
    .leftJoin(messages, eq(messages.problemId, problems.id))
    .where(isNull(problems.closedAt))
    .orderBy(problems.openedAt, problems.key);
  const told: { title: string; since: Date }[] = [];
  let silent = 0;
  for (const { problem, message } of open) {
    const title = await followOpen(tx, problem, message, input);
    if (title === null) silent += 1;
    // When its own message left just now or still has to, the reminder would tell the owner
    // twice. One that Discord does not take may never come.
    else if (isKnown(message, input.now) || isStuck(message, input.now))
      told.push({ title, since: problem.since });
  }
  await followEnds(tx, input);
  await remind(tx, told, silent, input);
}

/** Both can wait for the same hour, and what sends the messages can be faster than a round. */
const isKnown = (message: Message | null, now: Date) =>
  !!message?.discordId &&
  message.replaceAt === null &&
  !(message.toldAt && between(message.toldAt, now) < JUST_NOW);

/** One with hours starts to wait again each morning, so its age counts too. */
const isStuck = (message: Message | null, now: Date) =>
  !!message &&
  ((message.waitsSince !== null && between(message.waitsSince, now) > WAITS_TOO_LONG) ||
    (message.replaceAt !== null && between(message.replaceAt, now) > WAITED_A_DAY) ||
    (message.discordId === null && between(message.createdAt, now) > WAITED_A_DAY));

/** Gives the title of its message, or null when there is none. */
async function followOpen(
  tx: Transaction,
  problem: Problem,
  message: Message | null,
  { lists, signals, now }: Input,
): Promise<string | null> {
  const { basis, ...words } = wordsOf(problem, signals, lists, now);
  const isTold = rowOf(lists.messages, words.row).send !== 'no';
  if (message) {
    // One that was sent stays as it was, when there is no message for what it became.
    if (message.discordId && !isTold) return message.title;
    if (message.discordId && !message.replaceAt && message.basis === basis) return message.title;
    const title = isTold ? words.title : null;
    // One that has yet to leave says what is so now. A time of today has no date in it.
    if (message.basis === basis && message.text === words.text) return title;
    await tx
      .update(messages)
      .set({ basis, ...words })
      .where(eq(messages.id, message.id));
    return title;
  }
  if (!isTold) return null;
  const set = { basis, ...words, problemId: problem.id };
  const old = await findOld(tx, problem);
  if (old) {
    const replaceAt = after(problem.openedAt, TOLD_AGAIN_AFTER);
    await tx
      .update(messages)
      .set({ ...set, isOver: false, replaceAt })
      .where(eq(messages.id, old.id));
  } else {
    const { hours } = rowOf(lists.messages, words.row);
    await tx.insert(messages).values({ ...set, ...madeAt(now, hours) });
  }
  return words.title;
}

/**
 * It waits for Discord from now on. Marked afterwards, as others are, messages of one round
 * would leave in any order: they have the same time.
 */
const madeAt = (now: Date, hours: Hours | undefined) => ({
  createdAt: now,
  waitsSince: isWithin(hours, now) ? now : null,
});

/** The message of the same problem, when that was over only a short time ago. */
async function findOld(tx: Transaction, { key, openedAt }: Problem) {
  const [old] = await tx
    .select({ id: messages.id })
    .from(messages)
    .innerJoin(problems, eq(messages.problemId, problems.id))
    .where(
      and(
        eq(problems.key, key),
        isNotNull(messages.discordId),
        gte(problems.closedAt, after(openedAt, -COMES_BACK_WITHIN)),
      ),
    )
    .orderBy(desc(problems.closedAt))
    .limit(1);
  return old;
}

/** Also for a message that did not leave yet: it can be on its way right now. */
async function followEnds(tx: Transaction, { lists }: Input): Promise<void> {
  const whole = alias(messages, 'whole');
  const over = await tx
    .select({ message: messages, problem: problems, whole: whole.title })
    .from(messages)
    .innerJoin(problems, eq(messages.problemId, problems.id))
    .leftJoin(whole, eq(whole.problemId, problems.partOf))
    .where(and(eq(messages.isOver, false), isNotNull(problems.closedAt)));
  for (const { message, problem, whole } of over) {
    const words = wordsOfEnd(problem, message.title, whole, lists.messages);
    await tx
      .update(messages)
      .set({ isOver: true, replaceAt: null, basis: null, ...words })
      .where(eq(messages.id, message.id));
  }
}

/** Once a day, at the first round in its hours. One that waits names what is open now. */
async function remind(
  tx: Transaction,
  told: { title: string; since: Date }[],
  /** How many are open without a message. */
  silent: number,
  { lists, now, self: { remindedOn } }: Input,
): Promise<void> {
  const { reminder } = lists.messages;
  const today = dayOf(now);
  const isTime = remindedOn !== today && isWithin(reminder.hours, now);
  // Also when nothing is open: what opens later today is news, and not a reminder.
  if (isTime) await tx.update(self).set({ remindedOn: today });

  const waits = and(eq(messages.row, 'reminder'), isNull(messages.discordId));
  const [waiting] = await tx.select().from(messages).where(waits);
  if (!waiting && !(isTime && reminder.send !== 'no')) return;
  if (told.length + silent === 0) {
    await tx.delete(messages).where(waits);
    return;
  }
  const words = wordsOfReminder(told, silent, lists.messages, now);
  if (!waiting) {
    const { hours } = reminder;
    await tx.insert(messages).values({ row: 'reminder', ...words, ...madeAt(now, hours) });
  } else if (waiting.text !== words.text) await tx.update(messages).set(words).where(waits);
}
