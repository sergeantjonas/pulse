import type { Server } from '@vyoh/server';
import type { FastifyReply } from 'fastify';
import { noStatusSchema, statusSchema } from '../contract/status.ts';
import { checkHashes, whoAsks } from './keys.ts';
import { type Lists, readersOf } from './lists.ts';
import type { Answer, Answers } from './rules/status.ts';

/** The answers of the last round, as text. Who asks never reaches the database. */
export function makeBoard() {
  let texts: Record<keyof Answers, string> | undefined;
  return {
    show: (answers: Answers | undefined) => {
      texts = answers && { page: textOf(answers.page), all: textOf(answers.all) };
    },
    read: (which: keyof Answers, now: Date) =>
      texts && `{"now":${JSON.stringify(now)},${texts[which]}`,
  };
}
export type StatusBoard = ReturnType<typeof makeBoard>;
/** Without its first bracket. */
const textOf = (answer: Answer) => JSON.stringify(answer).slice(1);

/** How the sites are and were: for the status page, and all of it for the console. */
export const status =
  (board: StatusBoard, lists: Lists, now: () => Date) => async (app: Server) => {
    checkHashes(lists.readers);
    const response = { 200: statusSchema, 503: noStatusSchema };

    function answer(which: keyof Answers, reply: FastifyReply) {
      // A copy would have an old `now`.
      reply.header('cache-control', 'no-store').type('application/json; charset=utf-8');
      // As text it passes by the schema, which would leave out a field that it does not have.
      const text = board.read(which, now());
      if (text !== undefined) return reply.send(text);
      const message = 'Pulse has not checked any site yet.';
      const none = { statusCode: 503, error: 'Service Unavailable', message };
      return reply.code(503).send(JSON.stringify(none));
    }

    app.get(
      '/status',
      {
        // Every open page asks once a minute.
        logLevel: 'warn',
        config: {
          contract: {
            users: ['status.vyoh.gg'],
            expect: 'Asked once a minute by every open page. Pulse makes it every 15 seconds.',
            whenDown: 'The page says that our monitoring does not answer, and keeps the history.',
          },
        },
        schema: { response },
      },
      async (_request, reply) => {
        // The page is on another address. This holds nothing that not everyone may know.
        reply.header('access-control-allow-origin', '*');
        return answer('page', reply);
      },
    );

    app.get(
      '/sites',
      {
        config: {
          contract: {
            users: ['console'],
            expect: 'Asked as often as the state. Every site by its own address.',
            whenDown: 'The console shows the sites as unknown.',
          },
        },
        schema: { response },
        onRequest: async (request) => {
          whoAsks(readersOf(lists, 'state'), request);
        },
      },
      async (_request, reply) => answer('all', reply),
    );
  };
