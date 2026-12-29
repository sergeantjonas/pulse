import type { Server } from '@vyoh/server';
import { and, desc, eq } from 'drizzle-orm';
import type * as z from 'zod/mini';
import { pastSchema, signalSchema } from '../contract/past.ts';
import { happenedAt } from './db/happened-at.ts';
import type { Db } from './db/open.ts';
import { facts } from './db/schema.ts';
import { checkHashes, whoAsks } from './keys.ts';
import { type Lists, readersOf } from './lists.ts';
import { earliest } from './rules/time.ts';

type Query = z.output<typeof signalSchema>;

export const lastFacts = (db: Pick<Db, 'select'>, { source, type, subject, most }: Query) =>
  db
    .select()
    .from(facts)
    .where(and(eq(facts.source, source), eq(facts.type, type), eq(facts.subject, subject)))
    .orderBy(desc(happenedAt(facts)), desc(facts.id))
    .limit(most);

/** The last facts of one signal, for who may read the state. */
export const past = (db: Db, lists: Lists) => async (app: Server) => {
  checkHashes(lists.readers);
  app.get(
    '/facts',
    {
      config: {
        contract: {
          users: ['console'],
          expect: 'Asked when someone opens a row, such as the nights of a server.',
          whenDown: 'The row says that its history did not come, with a button to ask again.',
        },
      },
      schema: { querystring: signalSchema, response: { 200: pastSchema } },
      // Before anything else is looked at, so a stranger does not even hear what is missing.
      onRequest: async (request) => {
        whoAsks(readersOf(lists, 'state'), request);
      },
    },
    async (request, reply) => {
      const rows = await lastFacts(db, request.query);
      reply.header('cache-control', 'no-store');
      return {
        facts: rows.map(({ id, time, receivedAt, outcome, text, data }) => ({
          id,
          time: earliest(time, receivedAt).toISOString(),
          receivedAt: receivedAt.toISOString(),
          outcome,
          text,
          data,
        })),
      };
    },
  );
};
