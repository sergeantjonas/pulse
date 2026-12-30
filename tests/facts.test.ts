import { and, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { acceptedSchema } from '../src/contract/fact.ts';
import { buildApp } from '../src/server/app.ts';
import { databases, facts, gaps, signals } from '../src/server/db/schema.ts';
import { DAY, HOUR, MINUTE } from '../src/server/rules/time.ts';
import { makeWorld } from './world.ts';

const world = makeWorld();
const { db, keys, fact, post, send, wait } = world;
afterAll(world.close);
beforeEach(async () => {
  for (const table of [facts, signals, databases, gaps]) await db.delete(table);
});

const backups = (change = {}) => fact('backups.vyoh', 'gg.vyoh.backups', 'vyoh', change);
const report = (change = {}) => fact('deployer.vyoh', 'gg.vyoh.server', 'vyoh', change);
const deploy = (change = {}) => fact('deployer.vyoh', 'gg.vyoh.deploy', 'hello', change);

test('keeps a fact, and answers as the contract says', async () => {
  const nextBefore = world.inFuture(27 * HOUR);
  const sent = backups({ data: { nextBefore, databases: [{ name: 'hello', bytes: 1258291 }] } });

  const response = await post(sent, keys.get('backups.vyoh'));

  expect(response.statusCode).toBe(200);
  expect(acceptedSchema.parse(response.json())).toEqual({
    duplicate: false,
    lastRoundAt: null,
    waiting: null,
  });
  const [kept] = await db.select().from(facts);
  expect(kept).toMatchObject({
    source: 'backups.vyoh',
    id: sent.id,
    outcome: 'ok',
    nextBefore: new Date(nextBefore),
    // Also what pulse does not know: it is for the console.
    data: { databases: [{ name: 'hello', bytes: 1258291 }] },
  });
});

test('keeps a text that only names what Postgres refuses', async () => {
  await send(deploy({ data: { outcome: 'failed', text: '\\u0000 cannot be converted to text' } }));

  expect(await db.select().from(facts)).toHaveLength(1);
});

test('takes the collecting as Prism sends it', async ({ onTestFinished }) => {
  onTestFinished(world.addSender('prism'));
  const time = world.now().toISOString();
  await send({
    specversion: '1.0',
    id: `prism/${time}`,
    source: 'prism',
    type: 'gg.vyoh.collecting',
    subject: 'prism',
    time,
    data: {
      outcome: 'failed',
      nextBefore: world.inFuture(2.5 * HOUR),
      text: 'engram: story.md is wrong or missing.',
    },
  } as never);

  expect(await db.select().from(facts)).toMatchObject([{ type: 'gg.vyoh.collecting' }]);
});

test('takes the content type of the standard as well', async () => {
  const response = await world.app.inject({
    method: 'POST',
    url: '/api/facts',
    headers: {
      authorization: `Bearer ${keys.get('backups.vyoh')}`,
      'content-type': 'application/cloudevents+json',
    },
    payload: JSON.stringify(backups()),
  });

  expect(response.statusCode).toBe(200);
});

test('a double is no harm, and changes nothing', async () => {
  const sent = backups();
  await send(sent);

  const again = { ...sent, data: { ...sent.data, outcome: 'failed', text: 'the same id' } };
  expect(await send(again)).toMatchObject({ duplicate: true });
  expect(await db.select().from(facts)).toHaveLength(1);
  expect(await db.select().from(signals)).toMatchObject([{ outcome: 'ok' }]);
});

test('a double is as new as the last time that it was sent', async () => {
  const sent = deploy();
  await send(sent);
  wait(HOUR);
  await send(sent);

  // Otherwise the fact would go after half a year, and a later double would be a new one.
  expect(await db.select().from(facts)).toMatchObject([{ receivedAt: world.now() }]);
  expect(await db.select().from(signals)).toMatchObject([{ receivedAt: world.now() }]);
});

test('the same id of another sender is another fact', async () => {
  await send(backups({ id: 'one' }));
  await send(fact('backups.vyoh-argus', 'gg.vyoh.backups', 'vyoh-argus', { id: 'one' }));

  expect(await db.select().from(facts)).toHaveLength(2);
});

test.each([
  ['no key', undefined],
  ['a wrong key', 'wrong'],
  ['the key of a reader', keys.get('console')],
])('refuses a fact with %s, also when nothing else is right', async (_, key) => {
  const response = await post({ nonsense: true }, key);

  expect(response.statusCode).toBe(401);
});

test.each([
  ['with the key of another sender', deploy(), 'backups.vyoh', 403],
  ['of a type that it may not send', { ...deploy(), source: 'backups.vyoh' }, 'backups.vyoh', 403],
  ['without the next time', backups({ data: { nextBefore: undefined } }), 'backups.vyoh', 400],
  [
    'with a next time that has passed',
    backups({ time: '2099-01-01T00:00:00Z' }),
    'backups.vyoh',
    400,
  ],
  [
    'that failed and does not say why',
    deploy({ data: { outcome: 'failed' } }),
    'deployer.vyoh',
    400,
  ],
  ['about another server', backups({ subject: 'vyoh-argus' }), 'backups.vyoh', 400],
  [
    'about a container without its project',
    { ...deploy(), type: 'gg.vyoh.container' },
    'deployer.vyoh',
    400,
  ],
  [
    'about copies in a place that nobody knows',
    { ...backups(), type: 'gg.vyoh.drill', subject: 'elsewhere' },
    'backups.vyoh',
    400,
  ],
  [
    'about another bot',
    { ...backups(), type: 'gg.vyoh.update-bot', subject: 'elsewhere' },
    'backups.vyoh',
    400,
  ],
  [
    'about the collecting of another site',
    { ...backups(), type: 'gg.vyoh.collecting', subject: 'elsewhere' },
    'backups.vyoh',
    400,
  ],
  ['of a type that nobody knows', { ...deploy(), type: 'gg.vyoh.nothing' }, 'deployer.vyoh', 400],
  [
    'with a NUL deep inside',
    backups({ data: { databases: [{ name: 'a', note: ['\0'] }] } }),
    'backups.vyoh',
    400,
  ],
  [
    'with half an emoji deep inside',
    backups({ data: { databases: [{ name: 'a', note: ['\ud83d'] }] } }),
    'backups.vyoh',
    400,
  ],
  [
    'that goes deeper than any report',
    {
      ...deploy(),
      data: { outcome: 'ok', deep: JSON.parse(`${'['.repeat(20_000)}${']'.repeat(20_000)}`) },
    },
    'deployer.vyoh',
    400,
  ],
])('refuses a fact %s', async (_, sent, sender, status) => {
  const response = await post(sent, keys.get(sender));

  expect(response.statusCode).toBe(status);
  expect(await db.select().from(facts)).toEqual([]);
});

test('an older fact that comes in later does not hide the newer one', async () => {
  const older = deploy({ data: { outcome: 'failed', text: 'it did not start' } });
  wait(MINUTE);
  await send(deploy());
  await send(older);

  expect(await db.select().from(facts)).toHaveLength(2);
  expect(await db.select().from(signals)).toMatchObject([{ outcome: 'ok' }]);
});

test('a fact from the future does not hide the ones after it', async () => {
  await send(deploy({ time: world.inFuture(DAY) }));
  wait(MINUTE);
  await send(deploy({ data: { outcome: 'failed', text: 'it did not start' } }));

  expect(await db.select().from(signals)).toMatchObject([{ outcome: 'failed' }]);
});

test('of the reports of every minute, only the newest and the changes stay', async () => {
  const full = { outcome: 'failed', text: 'the disk is full' } as const;
  for (const data of [{}, {}, {}, full, full, full, {}, {}]) {
    await send(report({ data }));
    // As a round would have left it.
    await db.update(signals).set({ state: 'fine' });
    wait(MINUTE);
  }

  const kept = await db.select().from(facts).orderBy(facts.receivedAt);
  expect(kept.map(({ outcome }) => outcome)).toEqual(['ok', 'failed', 'ok', 'ok']);
});

test('follows the databases of a server, and when a round looked at them', async () => {
  await send(report({ data: { databases: ['hello', 'old'] } }));
  await send(backups({ data: { databases: [{ name: 'hello' }] } }));
  await send(report({ data: { databases: ['hello', 'new'] } }));

  const rows = await db
    .select()
    .from(databases)
    .where(and(eq(databases.server, 'vyoh'), isNull(databases.leftAt)))
    .orderBy(databases.name);
  expect(rows.map(({ name, lastBackupAt }) => [name, lastBackupAt !== null])).toEqual([
    ['hello', true],
    ['new', false],
  ]);
});

test('a wrong clock counts as a failure, and not as the last good time', async () => {
  await send(report());
  const good = world.now();
  wait(MINUTE);
  await send(report({ time: world.inFuture(-2 * MINUTE) }));
  wait(MINUTE);
  await send(report({ time: world.inFuture(-2 * MINUTE) }));

  expect(await db.select().from(signals)).toMatchObject([
    { failures: 2, failingSince: new Date(world.inFuture(-MINUTE)), lastOkAt: good },
  ]);
});

test('failures are only in a row without a time in which nothing came', async () => {
  const full = { data: { outcome: 'failed', text: 'the disk is full' } };
  await send(report(full));
  wait(6 * MINUTE);
  await send(report(full));

  expect(await db.select().from(signals)).toMatchObject([
    { failures: 1, failingSince: world.now() },
  ]);
});

describe('a restore', () => {
  const restore = (server: string, subject: string, ago: number) =>
    fact(`deployer.${server}`, 'gg.vyoh.restore', subject, {
      data: { dumpedAt: world.inFuture(-ago) },
    });

  test('of pulse itself is a time without facts, since the dump', async () => {
    await send(restore('vyoh-argus', 'pulse', HOUR));

    expect(await db.select().from(gaps)).toMatchObject([
      { from: new Date(world.inFuture(-HOUR)), until: world.now(), reason: 'restored' },
    ]);
  });

  test.each([
    ['of another project', 'vyoh-argus', 'hello'],
    ['that another server tells of', 'vyoh', 'pulse'],
  ])('%s is not', async (_, server, subject) => {
    await send(restore(server, subject, HOUR));

    expect(await db.select().from(gaps)).toEqual([]);
  });

  test('becomes one with the gaps that it touches, and with no other', async () => {
    const gap = (from: number, until: number) => ({
      from: new Date(world.inFuture(from)),
      until: new Date(world.inFuture(until)),
      reason: 'stopped' as const,
    });
    const [oldest] = await db
      .insert(gaps)
      .values([gap(-70 * MINUTE, -50 * MINUTE), gap(-10 * MINUTE, 0), gap(-DAY, -2 * HOUR)])
      .returning();
    await send(restore('vyoh-argus', 'pulse', HOUR));

    expect(await db.select().from(gaps).orderBy(gaps.from)).toEqual([
      expect.objectContaining(gap(-DAY, -2 * HOUR)),
      { ...oldest, until: world.now(), reason: 'restored' },
    ]);
  });
});

test('the real lists are good, and let nobody in who is not on them', async () => {
  const app = buildApp({ logger: false });
  const response = await app.inject({ method: 'POST', url: '/api/facts', payload: report() });
  await app.close();

  expect(response.statusCode).toBe(401);
});

test.each([
  ['something else than a hash', 'abc', 'Number 1 in a list has no SHA-256 hash'],
  [
    'the hash of an empty key',
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    'Number 1 in a list has the hash of an empty key',
  ],
])('a list with %s does not start', async (_, keyHash, reason) => {
  const [sender] = world.lists.senders;
  const senders = sender ? [{ ...sender, keyHash }] : [];
  const app = buildApp({ logger: false, lists: { ...world.lists, senders } });

  await expect(app.ready()).rejects.toThrow(reason);
  await app.close();
});
