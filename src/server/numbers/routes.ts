import type { Server } from '@vyoh/server';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  containerNumbersSchema,
  containerSchema,
  noNumbersSchema,
  numbersNowSchema,
  periodSchema,
  projectNumbersSchema,
  serverNumbersSchema,
  siteNumbersSchema,
} from '../../contract/numbers.ts';
import type { Db } from '../db/open.ts';
import { readSignals } from '../db/read.ts';
import { checkHashes, whoAsks } from '../keys.ts';
import { type Lists, readersOf } from '../lists.ts';
import { reportOf } from '../read-data.ts';
import { refuse } from '../refuse.ts';
import { MINUTE, SECOND } from '../rules/time.ts';
import { isReport, isSite, watch } from '../rules/watch.ts';
import {
  type Known,
  ofContainer,
  ofNow,
  ofProjects,
  ofServers,
  ofSites,
  type Question,
} from './answers.ts';
import { makeKeeper } from './keep.ts';
import type { Ask } from './prometheus.ts';
import { PERIODS } from './questions.ts';

/** For all questions of one answer together. */
const PATIENCE = 10 * SECOND;
/** How long an answer is given again. Its last point is complete, so it hardly changes. */
const IS_KEPT = MINUTE;
const NOW_IS_KEPT = 10 * SECOND;

const OVER_TIME = {
  users: ['console'] as [string],
  expect: 'While its page is open: a day every minute, a week or a month every 10 minutes.',
  whenDown: 'The page says once that the numbers over time do not answer, and shows the rest.',
};

/** The numbers of before, which Prometheus keeps, in the form that the graphs of the console need. */
export const numbers =
  (db: Db, lists: Lists, now: () => Date, ask: Ask | undefined) => async (app: Server) => {
    checkHashes(lists.readers);
    const keep = makeKeeper(now);
    /** The answers that failed the last time. */
    const failing = new Set<string>();

    /**
     * Without an answer to one of the questions it gives nothing: half of the numbers would
     * look like a server that measured nothing.
     */
    async function answer<T>(
      reply: FastifyReply,
      { name, ms = IS_KEPT, known }: { name: string; ms?: number; known: Known },
      make: (question: Question) => Promise<T>,
    ) {
      reply.header('cache-control', 'no-store');
      try {
        if (!ask) throw new Error('nobody said where it is');
        const found = await keep(name, ms, () => {
          const over = new AbortController();
          const stop = AbortSignal.any([over.signal, AbortSignal.timeout(PATIENCE)]);
          const askInTime: Question['ask'] = (question, moments) => ask(question, moments, stop);
          // After one that failed, nobody waits for the others.
          return make({ now: now(), known, keep, ask: askInTime }).finally(() => over.abort());
        });
        if (failing.delete(name)) app.log.info({ name }, 'the numbers over time are back');
        return found;
      } catch (error) {
        // It is asked every minute, so only the first of a row is in the log.
        if (!failing.has(name))
          app.log.warn({ name, reason: String(error) }, 'no numbers over time');
        failing.add(name);
        const message = 'The numbers over time do not answer.';
        return reply.code(503).send({ statusCode: 503, error: 'Service Unavailable', message });
      }
    }

    async function readKnown(): Promise<Known> {
      const read = await db.transaction(readSignals, { accessMode: 'read only' });
      const watched = watch({ lists, ...read });
      const reports = watched.filter(isReport).flatMap(({ signal }) => signal ?? []);
      return {
        servers: lists.senders.flatMap(({ server, types }) =>
          server !== undefined && types['gg.vyoh.server'] ? [server] : [],
        ),
        reports: reports.map((report) => ({ ...reportOf(report), server: report.subject })),
        // As `GET /api/sites` has them: without a check, a site has no history there either.
        addresses: watched.filter(isSite).flatMap(({ signal }) => signal?.subject ?? []),
      };
    }

    const onRequest = async (request: FastifyRequest) => {
      whoAsks(readersOf(lists, 'state'), request);
    };

    app.get(
      '/numbers/servers',
      {
        config: { contract: OVER_TIME },
        schema: {
          querystring: periodSchema,
          response: { 200: serverNumbersSchema, 503: noNumbersSchema },
        },
        onRequest,
      },
      async ({ query: { period } }, reply) =>
        answer(reply, { name: `servers ${period}`, known: await readKnown() }, (question) =>
          ofServers(question, PERIODS[period]),
        ),
    );

    app.get(
      '/numbers/projects',
      {
        config: { contract: OVER_TIME },
        schema: {
          querystring: periodSchema,
          response: { 200: projectNumbersSchema, 503: noNumbersSchema },
        },
        onRequest,
      },
      async ({ query: { period } }, reply) =>
        answer(reply, { name: `projects ${period}`, known: await readKnown() }, (question) =>
          ofProjects(question, PERIODS[period]),
        ),
    );

    app.get(
      '/numbers/sites',
      {
        config: { contract: OVER_TIME },
        schema: {
          querystring: periodSchema,
          response: { 200: siteNumbersSchema, 503: noNumbersSchema },
        },
        onRequest,
      },
      async ({ query: { period } }, reply) =>
        answer(reply, { name: `sites ${period}`, known: await readKnown() }, (question) =>
          ofSites(question, PERIODS[period]),
        ),
    );

    app.get(
      '/numbers/now',
      {
        config: {
          contract: {
            users: ['console'],
            expect: 'Every minute, while its page is open.',
            whenDown: 'The page has no processor, network and answer time of now.',
          },
        },
        schema: { response: { 200: numbersNowSchema, 503: noNumbersSchema } },
        onRequest,
      },
      async (_request, reply) =>
        answer(reply, { name: 'now', ms: NOW_IS_KEPT, known: await readKnown() }, ofNow),
    );

    app.get(
      '/numbers/container',
      {
        config: {
          contract: {
            users: ['console'],
            expect: 'Every minute, only while a problem with that container is open.',
            whenDown: 'The problem has no graph.',
          },
        },
        schema: {
          querystring: containerSchema,
          response: { 200: containerNumbersSchema, 503: noNumbersSchema },
        },
        onRequest,
      },
      async ({ query: { server, name } }, reply) => {
        const known = await readKnown();
        const report = known.reports.find((one) => one.server === server);
        // So nothing that a stranger made up gets into a question.
        if (!report?.containers.some((one) => one.name === name)) {
          throw refuse(404, 'The newest report of that server names no such container.');
        }
        return answer(reply, { name: `container ${server} ${name}`, known }, (question) =>
          ofContainer(question, server, name),
        );
      },
    );
  };
