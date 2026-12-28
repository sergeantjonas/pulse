import type { Server } from '@vyoh/server';
import { isNull } from 'drizzle-orm';
import { type State, stateSchema } from '../contract/state.ts';
import type { Db } from './db/open.ts';
import { readSignals } from './db/read.ts';
import { problems, self } from './db/schema.ts';
import { checkHashes, whoAsks } from './keys.ts';
import type { Lists } from './lists.ts';
import { type Watched, watch } from './rules/watch.ts';

/** Everything that pulse knows, as the last round left it. */
export const state = (db: Db, lists: Lists) => async (app: Server) => {
  checkHashes(lists.readers);
  app.get(
    '/state',
    {
      config: {
        contract: {
          users: ['console'],
          expect: 'Asked when its page opens. Pulse works it out every 15 seconds.',
          whenDown:
            'The console shows everything as unknown, with the age of the last answer that it had.',
        },
      },
      schema: { response: { 200: stateSchema } },
      onRequest: async (request) => {
        whoAsks(lists.readers, request);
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
      const open = await tx
        .select()
        .from(problems)
        .where(isNull(problems.closedAt))
        .orderBy(problems.openedAt, problems.key);
      const watched = watch({ lists, ...(await readSignals(tx)) });
      return {
        lastRoundAt: textOf(row?.lastRoundAt),
        problems: open.map(({ id, kind, subject, server, since, openedAt, parts }) => ({
          id,
          kind,
          subject,
          server,
          parts,
          since: since.toISOString(),
          openedAt: openedAt.toISOString(),
        })),
        signals: watched.map(describe),
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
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
