import { type AppOptions, createServer, type Server } from '@vyoh/server';
import { openDatabase } from '@vyoh/server/database';
import { en } from 'zod/locales';
import * as z from 'zod/mini';
import pkg from '../../package.json' with { type: 'json' };
import * as schema from './db/schema.ts';
import { facts } from './facts.ts';
import { LISTS, type Lists } from './lists.ts';

// zod/mini has no texts of its own: without these, a refused request only
// hears "Invalid input".
z.config(en());

type PulseOptions = AppOptions & {
  /** The tests have their own senders and sites. */
  lists?: Lists;
  /** The tests have a clock of their own. */
  now?: () => Date;
};

export function buildApp({
  lists = LISTS,
  now = () => new Date(),
  ...options
}: PulseOptions = {}): Server {
  const app = createServer({
    name: pkg.name,
    toJsonSchema: (schema) => z.toJSONSchema(schema, { io: 'input' }),
    ...options,
  });
  const db = openDatabase(app, schema);
  app.register(facts(db, lists, now), { prefix: '/api' });
  return app;
}
