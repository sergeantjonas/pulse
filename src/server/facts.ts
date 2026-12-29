import type { Server } from '@vyoh/server';
import type { FastifyRequest } from 'fastify';
import { acceptedSchema, canBeKept, type Fact, factSchema } from '../contract/fact.ts';
import type { Db } from './db/open.ts';
import { checkHashes, whoAsks } from './keys.ts';
import { type Lists, ruleFor, type Sender } from './lists.ts';
import { lookAtWaiting } from './messages/waiting.ts';
import { record } from './record.ts';
import { refuse } from './refuse.ts';
import { isLive } from './rules/fact.ts';

/** Takes facts from the senders on the list, each with a key of its own. */
export const facts = (db: Db, lists: Lists, now: () => Date) => async (app: Server) => {
  // The type that the standard asks for. Plain JSON works as well.
  app.addContentTypeParser(
    'application/cloudevents+json',
    { parseAs: 'string' },
    app.getDefaultJsonParser('error', 'error'),
  );
  checkHashes(lists.senders);
  const senders = new WeakMap<FastifyRequest, Sender>();
  // A fact that is refused stays wrong, and nothing else would show it.
  app.addHook('onError', async (request, _reply, { statusCode = 500, message }) => {
    const source = senders.get(request)?.source;
    if (source && statusCode < 500) app.log.warn({ source, reason: message }, 'refused a fact');
  });

  app.post(
    '/facts',
    {
      // Two servers say every minute that they are alive.
      logLevel: 'warn',
      config: {
        contract: {
          users: ['the deployers', 'the programs on the servers', 'the update bot', 'projects'],
          expect: 'At the times that each sender says itself, with nextBefore.',
          whenDown:
            'The sender keeps the fact and sends it again, until it gets this answer. A fact that is refused with a 4xx stays wrong: that is a fault in the sender or in the list of pulse.',
        },
      },
      schema: { body: factSchema, response: { 200: acceptedSchema } },
      // Before the body is read, so nothing of a stranger is parsed.
      onRequest: async (request) => {
        senders.set(request, whoAsks(lists.senders, request));
      },
    },
    async (request) => {
      const fact = request.body;
      const sender = senders.get(request);
      const { source, id, type, subject } = fact;
      mayBeSent(fact, sender);
      const { outcome, nextBefore, text, ...data } = fact.data;
      const { duplicate, lastRoundAt } = await record(
        db,
        lists,
        {
          source,
          id,
          type,
          subject,
          outcome,
          data,
          time: new Date(fact.time),
          nextBefore: nextBefore === undefined ? null : new Date(nextBefore),
          text: text ?? null,
        },
        now(),
      );
      if (!duplicate && !isLive(type)) {
        app.log.info({ source, id, type, subject, outcome }, 'a fact');
      }
      // The titles say what is wrong, so nobody else gets them.
      const waiting = sender?.watchesPulse ? await lookAtWaiting(db, lists, now()) : null;
      return {
        duplicate,
        lastRoundAt: lastRoundAt?.toISOString() ?? null,
        waiting: waiting && { ...waiting, since: waiting.since.toISOString() },
      };
    },
  );
};

/** The rules look for these by the name of the server, and so does the owner. */
const ABOUT_SERVER: ReadonlySet<Fact['type']> = new Set([
  'gg.vyoh.server',
  'gg.vyoh.backups',
  'gg.vyoh.copies',
  'gg.vyoh.system-updates',
  'gg.vyoh.restart',
]);

/** What the shape of a fact cannot say, because it depends on who sends it. */
function mayBeSent({ source, type, subject, time, data }: Fact, sender: Sender | undefined): void {
  if (sender?.source !== source) throw refuse(403, `This key is not the one of ${source}.`);
  const rule = ruleFor(sender, type);
  if (rule === undefined) throw refuse(403, `${source} may not send ${type}.`);
  if (rule.nextBefore && data.nextBefore === undefined) {
    throw refuse(400, `body.data.nextBefore: ${type} has to say when the next one comes.`);
  }
  if (data.nextBefore !== undefined && new Date(data.nextBefore) <= new Date(time)) {
    throw refuse(400, 'body.data.nextBefore: has to be after body.time.');
  }
  if (ABOUT_SERVER.has(type) && subject !== sender.server) {
    throw refuse(400, `body.subject: ${source} runs on ${sender.server}, and not on ${subject}.`);
  }
  if (!canAllBeKept(data, DEEPEST)) {
    throw refuse(400, 'body.data: may not contain NUL or half a character, or be too deep.');
  }
}

// Far more than any report has, and far less than what ends in a full stack.
const DEEPEST = 50;

/** Also what is deep inside, and the names of the fields. */
function canAllBeKept(value: unknown, depth: number): boolean {
  if (depth === 0) return false;
  if (typeof value === 'string') return canBeKept(value);
  if (typeof value !== 'object' || value === null) return true;
  return Object.entries(value).every(
    ([name, one]) => canBeKept(name) && canAllBeKept(one, depth - 1),
  );
}
