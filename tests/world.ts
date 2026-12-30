import { createHash, randomBytes } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import type * as z from 'zod/mini';
import type { acceptedSchema, Fact } from '../src/contract/fact.ts';
import { buildApp } from '../src/server/app.ts';
import { LISTS, type Lists, type Sender } from '../src/server/lists.ts';
import { MESSAGES } from '../src/server/messages/table.ts';
import { DAY, HOUR, MINUTE } from '../src/server/rules/time.ts';
import { makeBoard } from '../src/server/status.ts';

/** Two servers that report, each with its nightly backups. */
export const SENDERS: Omit<Sender, 'keyHash'>[] = ['vyoh', 'vyoh-argus'].flatMap((server) => [
  {
    source: `deployer.${server}`,
    server,
    types: {
      'gg.vyoh.server': { nextBefore: true },
      'gg.vyoh.container': { nextBefore: false },
      'gg.vyoh.deploy': { nextBefore: false },
      'gg.vyoh.restore': { nextBefore: false },
      ...(server === 'vyoh' && { 'gg.vyoh.way-out': { nextBefore: false } }),
    },
    watchesPulse: server === 'vyoh',
  },
  { source: `backups.${server}`, server, types: { 'gg.vyoh.backups': { nextBefore: true } } },
]);
/** Only for a test about them, or they would be late in all the others. */
const OTHERS: Omit<Sender, 'keyHash'>[] = [
  { source: 'drill', types: { 'gg.vyoh.drill': { nextBefore: true } } },
  { source: 'update-bot', types: { 'gg.vyoh.update-bot': { nextBefore: true } } },
  { source: 'prism', server: 'vyoh', types: { 'gg.vyoh.collecting': { nextBefore: true } } },
  {
    source: 'scripts.vyoh-argus',
    server: 'vyoh-argus',
    types: {
      'gg.vyoh.copies': { nextBefore: true },
      'gg.vyoh.system-updates': { nextBefore: true },
      'gg.vyoh.restart': { nextBefore: false },
    },
  },
];

type Accepted = z.infer<typeof acceptedSchema>;
type FactOf<Type extends Fact['type']> = Extract<Fact, { type: Type }>;
type Change<Type extends Fact['type']> = Partial<Omit<FactOf<Type>, 'data'>> & {
  data?: Partial<FactOf<Type>['data']>;
};

/** Pulse with a database, senders and a clock of its own. */
export function makeWorld(change: Partial<Lists> = {}) {
  const keys = new Map(
    [...[...SENDERS, ...OTHERS].map(({ source }) => source), 'console', 'prometheus'].map(
      (name) => [name, randomBytes(32).toString('base64url')],
    ),
  );
  const keyHash = (name: string) =>
    createHash('sha256')
      .update(keys.get(name) ?? '')
      .digest('hex');
  const lists: Lists = {
    senders: SENDERS.map((sender) => ({ ...sender, keyHash: keyHash(sender.source) })),
    readers: [
      { name: 'console', keyHash: keyHash('console'), reads: 'state' },
      { name: 'prometheus', keyHash: keyHash('prometheus'), reads: 'metrics' },
    ],
    sites: [],
    page: {
      groups: [
        { id: 'sites', name: 'Sites' },
        { id: 'media', name: 'Media' },
      ],
      leaveOut: ['pulse'],
    },
    ownServer: 'vyoh-argus',
    ownProject: 'pulse',
    disks: LISTS.disks,
    messages: MESSAGES,
    ...change,
  };

  let now = new Date('2027-01-10T12:00:00Z');
  let count = 0;
  const db = drizzle(process.env.DATABASE_URL ?? '');
  const board = makeBoard();
  const app = buildApp({ logger: false, lists, board, now: () => now });

  const post = (body: object, key: string | undefined) =>
    app.inject({
      method: 'POST',
      url: '/api/facts',
      headers: key === undefined ? {} : { authorization: `Bearer ${key}` },
      payload: body,
    });

  /** A good fact of this kind, sent now. A server and its backups say when they come again. */
  function fact<Type extends Fact['type']>(
    source: string,
    type: Type,
    subject: string,
    { data, ...envelope }: Change<Type> = {},
  ) {
    count += 1;
    const usual: Record<Fact['type'], object> = {
      'gg.vyoh.server': {
        nextBefore: inFuture(5 * MINUTE),
        projects: [],
        containers: [],
        databases: [],
      },
      'gg.vyoh.backups': { nextBefore: inFuture(27 * HOUR), databases: [] },
      'gg.vyoh.drill': { nextBefore: inFuture(95 * DAY) },
      'gg.vyoh.copies': { nextBefore: inFuture(DAY) },
      'gg.vyoh.system-updates': { nextBefore: inFuture(DAY) },
      'gg.vyoh.restart': {},
      'gg.vyoh.update-bot': { nextBefore: inFuture(DAY) },
      'gg.vyoh.collecting': { nextBefore: inFuture(2.5 * HOUR) },
      'gg.vyoh.container': {},
      'gg.vyoh.deploy': {},
      'gg.vyoh.restore': { dumpedAt: now.toISOString() },
      'gg.vyoh.way-out': {},
    };
    return {
      specversion: '1.0',
      id: `${count}`,
      source,
      type,
      subject,
      time: now.toISOString(),
      ...envelope,
      data: { outcome: 'ok', ...usual[type], ...data },
    };
  }

  const inFuture = (ms: number) => new Date(now.getTime() + ms).toISOString();

  return {
    app,
    board,
    lists,
    /** Gives what puts the list back. */
    addSender: (source: string) => {
      const { senders } = lists;
      const added = OTHERS.filter((one) => one.source === source);
      lists.senders = [...senders, ...added.map((one) => ({ ...one, keyHash: keyHash(source) }))];
      return () => {
        lists.senders = senders;
      };
    },
    db,
    keys,
    fact,
    post,
    inFuture,
    now: () => now,
    /** For a test in which the hour matters. */
    setNow: (moment: Date) => {
      now = moment;
    },
    wait: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    /** Sends a fact with the key of its sender, and gives what pulse answers. */
    async send(sent: { source: string }) {
      const response = await post(sent, keys.get(sent.source));
      if (response.statusCode !== 200) throw new Error(response.body);
      return response.json<Accepted>();
    },
    close: () => Promise.all([app.close(), db.$client.end()]),
  };
}
