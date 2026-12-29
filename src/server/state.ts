import type { Server } from '@vyoh/server';
import { and, desc, eq, gte, isNull, ne } from 'drizzle-orm';
import { type State, stateSchema } from '../contract/state.ts';
import type { Db } from './db/open.ts';
import { readSignals } from './db/read.ts';
import { messages, problems, self } from './db/schema.ts';
import { checkHashes, whoAsks } from './keys.ts';
import { type Lists, readersOf } from './lists.ts';
import { rowOf } from './messages/words.ts';
import { MISSED_FOR } from './rules/limits.ts';
import { after } from './rules/time.ts';
import { isChecked, isSite, type Watched, watch } from './rules/watch.ts';

/** Everything that pulse knows, as the last round left it. */
export const state = (db: Db, lists: Lists) => async (app: Server) => {
  checkHashes(lists.readers);
  app.get(
    '/state',
    {
      config: {
        contract: {
          users: ['console'],
          expect:
            'Asked once a minute, and every 15 seconds while its page is open. Pulse works it out every 15 seconds.',
          whenDown:
            'The console shows everything as unknown, with the age of the last answer that it had.',
        },
      },
      schema: { response: { 200: stateSchema } },
      onRequest: async (request) => {
        whoAsks(readersOf(lists, 'state'), request);
      },
    },
    async (_request, reply) => {
      reply.header('cache-control', 'no-store');
      return readState(db, lists);
    },
  );
};

async function readState(db: Db, lists: Lists): Promise<State> {
  // In one snapshot, or a round in between would give new problems beside old states.
  return db.transaction(
    async (tx) => {
      const [row] = await tx.select().from(self);
      const withMessages = () =>
        tx
          .select({ problem: problems, message: messages })
          .from(problems)
          .leftJoin(messages, eq(messages.problemId, problems.id));
      const open = await withMessages()
        .where(isNull(problems.closedAt))
        .orderBy(problems.openedAt, problems.key);
      // Without a round there is nothing to miss.
      const limit = after(row?.lastRoundAt ?? new Date(0), -MISSED_FOR);
      const missed = await withMessages()
        .where(
          and(
            gte(problems.closedAt, limit),
            // What is part of another problem is told with that one.
            ne(problems.ending, 'part'),
            eq(messages.isOver, true),
            isNull(messages.discordId),
          ),
        )
        .orderBy(desc(problems.closedAt), problems.key);
      const watched = watch({ lists, ...(await readSignals(tx)) });
      return {
        lastRoundAt: textOf(row?.lastRoundAt),
        problems: open.map(({ problem, message }) => ({
          ...tellAbout(problem),
          message: hasLeft(message, lists),
        })),
        missed: missed.map(({ problem }) => ({
          ...tellAbout(problem),
          closedAt: (problem.closedAt ?? problem.openedAt).toISOString(),
        })),
        // What only shows whether there is a network says nothing about us.
        signals: watched.filter((one) => !isChecked(one) || isSite(one)).map(describe),
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

type Problem = typeof problems.$inferSelect;
const tellAbout = ({ id, kind, subject, server, since, openedAt, parts }: Problem) => ({
  id,
  kind,
  subject,
  server,
  parts,
  since: since.toISOString(),
  openedAt: openedAt.toISOString(),
});

function hasLeft(message: typeof messages.$inferSelect | null, lists: Lists): string {
  if (message?.discordId) return 'sent';
  if (!message || rowOf(lists.messages, message.row).send === 'no') return 'none';
  return 'waiting';
}

const textOf = (moment: Date | null | undefined) => moment?.toISOString() ?? null;

function describe({ name, server, project, before, signal }: Watched): State['signals'][number] {
  return {
    ...name,
    server: server ?? null,
    project: project ?? null,
    state: before.state,
    why: before.why,
    since: textOf(before.since),
    lastOkAt: textOf(signal?.lastOkAt),
    fact: signal && {
      id: signal.factId,
      outcome: signal.outcome,
      text: signal.text,
      data: signal.data,
      time: signal.time.toISOString(),
      receivedAt: signal.receivedAt.toISOString(),
      nextBefore: textOf(signal.nextBefore),
    },
  };
}
