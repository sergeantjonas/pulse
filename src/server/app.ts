import { type AppOptions, createServer, type Server } from '@vyoh/server';
import { openDatabase } from '@vyoh/server/database';
import { en } from 'zod/locales';
import * as z from 'zod/mini';
import pkg from '../../package.json' with { type: 'json' };
import { makeChecker } from './check-sites.ts';
import * as schema from './db/schema.ts';
import { facts } from './facts.ts';
import { LISTS, type Lists } from './lists.ts';
import { type Discord, openChannel } from './messages/discord.ts';
import { makeTeller, TIME_BETWEEN_TELLS } from './messages/tell.ts';
import { metrics } from './metrics.ts';
import { makeCollectorWatch } from './numbers/collectors.ts';
import { openPrometheus, type Prometheus } from './numbers/prometheus.ts';
import { numbers } from './numbers/routes.ts';
import { makePinger } from './outside-check.ts';
import { past } from './past.ts';
import { repeat } from './repeat.ts';
import { doRound } from './round.ts';
import {
  TIME_BETWEEN_CHECKS,
  TIME_BETWEEN_LOOKS,
  TIME_BETWEEN_PINGS,
  TIME_BETWEEN_ROUNDS,
} from './rules/limits.ts';
import { runs } from './runs.ts';
import { state } from './state.ts';
import { makeBoard, type StatusBoard, status } from './status.ts';

// zod/mini has no texts of its own: without these, a refused request only
// hears "Invalid input".
z.config(en());

type PulseOptions = AppOptions & {
  /** The tests have their own senders and sites. */
  lists?: Lists;
  /** The tests have a clock of their own. */
  now?: () => Date;
  /** Only where the server really runs. A test does its own rounds. */
  hasRounds?: boolean;
  /** What the last round found to show of the sites. */
  board?: StatusBoard;
  /** Without it, pulse tells nobody what it finds. */
  discord?: Discord;
  /** The address of the check at healthchecks.io that mails when pulse cannot tell anything. */
  outsideCheck?: string;
  /** Where the numbers of before are. Without it, nobody gets those. */
  numbers?: Prometheus;
};

export function buildApp({
  lists = LISTS,
  now = () => new Date(),
  hasRounds = false,
  board = makeBoard(),
  discord,
  outsideCheck,
  numbers: prometheus,
  ...options
}: PulseOptions = {}): Server {
  const app = createServer({
    name: pkg.name,
    toJsonSchema: (schema) => z.toJSONSchema(schema, { io: 'input' }),
    ...options,
  });
  const db = openDatabase(app, schema);
  app.register(facts(db, lists, now), { prefix: '/api' });
  app.register(past(db, lists), { prefix: '/api' });
  app.register(runs(db, lists, now), { prefix: '/api' });
  app.register(state(db, lists), { prefix: '/api' });
  app.register(metrics(db, lists, now), { prefix: '/api' });
  app.register(status(board, lists, now), { prefix: '/api' });
  const ask = prometheus && openPrometheus(prometheus);
  app.register(numbers(db, lists, now, ask), { prefix: '/api' });
  if (hasRounds) {
    const round = async () => board.show(await doRound(db, lists, now()));
    app.register(repeat({ name: 'a round', do: round, pause: TIME_BETWEEN_ROUNDS }));
    const check = makeChecker(db, lists, now);
    const work = { name: 'checking the sites', do: check, pause: TIME_BETWEEN_CHECKS };
    app.register(repeat({ ...work, isSteady: true, needsSecrets: true }));
  }
  if (discord) {
    // Beside the rounds and not in them. With a Discord that is slow, a round would come
    // so late that pulse looks away.
    const tell = makeTeller(db, lists, openChannel(discord), app.log);
    const work = {
      name: 'telling Discord',
      do: (stop: AbortSignal) => tell(now(), stop),
      pause: TIME_BETWEEN_TELLS,
    };
    app.register(repeat({ ...work, needsSecrets: true }));
  }
  if (hasRounds && ask) {
    const look = makeCollectorWatch(db, lists, ask);
    const work = { name: 'looking at the collectors', do: () => look(now()) };
    app.register(repeat({ ...work, pause: TIME_BETWEEN_LOOKS, needsSecrets: true }));
  }
  if (outsideCheck) {
    const ping = makePinger(db, lists, outsideCheck, app.log);
    const work = { name: 'a ping', do: () => ping(now()), pause: TIME_BETWEEN_PINGS };
    app.register(repeat({ ...work, needsSecrets: true }));
  }
  return app;
}
