import type { Server } from '@vyoh/server';
import { and, desc, gte, notInArray, sql } from 'drizzle-orm';
import { runsSchema } from '../contract/runs.ts';
import { happenedAt } from './db/happened-at.ts';
import type { Db } from './db/open.ts';
import { facts } from './db/schema.ts';
import { checkHashes, whoAsks } from './keys.ts';
import { type Lists, readersOf, senderOf } from './lists.ts';
import { CERTIFICATE, COLLECTOR, DISK, SITE } from './rules/fact.ts';
import { after, DAY, earliest } from './rules/time.ts';

const HOW_FAR = 30 * DAY;
const DEPLOY = 'gg.vyoh.deploy';
const BACKUPS = 'gg.vyoh.backups';
const COLLECTING = 'gg.vyoh.collecting';
/**
 * How something is, and not what was done. All others are runs, also a type that comes later.
 * The collecting is every hour, and would be nearly all of the answer.
 */
const NO_RUNS = [
  'gg.vyoh.server',
  'gg.vyoh.container',
  SITE,
  CERTIFICATE,
  DISK,
  COLLECTOR,
  COLLECTING,
];

/** What was done in the last 30 days, for the marks in the graphs. */
export const runs = (db: Db, lists: Lists, now: () => Date) => async (app: Server) => {
  checkHashes(lists.readers);
  app.get(
    '/runs',
    {
      config: {
        contract: {
          users: ['console'],
          expect: 'Asked when the page opens, and every minute.',
          whenDown: 'The graphs have no marks, and the rows say that their history did not come.',
        },
      },
      schema: { response: { 200: runsSchema } },
      onRequest: async (request) => {
        whoAsks(readersOf(lists, 'state'), request);
      },
    },
    async (_request, reply) => {
      const limit = after(now(), -HOW_FAR);
      const { type, data } = facts;
      const rows = await db
        .select()
        .from(facts)
        .where(
          and(
            // It never came in before it happened, and only this one has an index.
            gte(facts.receivedAt, limit),
            gte(happenedAt(facts), limit),
            notInArray(type, NO_RUNS),
            // About the site of a version that was live already.
            sql`not (${type} = ${DEPLOY} and coalesce(${data}->>'result', '') in ('down', 'back'))`,
          ),
        )
        .orderBy(desc(happenedAt(facts)), desc(facts.id));
      reply.header('cache-control', 'no-store');
      return {
        runs: rows.map(({ source, type, subject, time, receivedAt, outcome, text, data }) => ({
          source,
          type,
          subject,
          server: senderOf(lists, source)?.server ?? null,
          time: earliest(time, receivedAt).toISOString(),
          outcome,
          text,
          // A sender can write anything there: the shape of a fact names neither of a deploy.
          deployNumber:
            type === DEPLOY && Number.isSafeInteger(data.deployNumber)
              ? (data.deployNumber as number)
              : null,
          databases:
            type === BACKUPS
              ? ((data.databases as Record<string, unknown>[] | undefined) ?? null)
              : null,
        })),
      };
    },
  );
};
