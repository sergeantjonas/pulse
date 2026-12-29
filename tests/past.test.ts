import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, expect, test } from 'vitest';
import { pastSchema } from '../src/contract/past.ts';
import { facts, signals } from '../src/server/db/schema.ts';
import { lastFacts } from '../src/server/past.ts';
import { DAY, HOUR, MINUTE } from '../src/server/rules/time.ts';
import { makeWorld } from './world.ts';

const world = makeWorld();
const { app, db, fact, keys, send, wait } = world;
afterAll(world.close);
beforeEach(async () => {
  for (const table of [facts, signals]) await db.delete(table);
});

const nights = { source: 'backups.vyoh', type: 'gg.vyoh.backups', subject: 'vyoh' };
const ask = (query: Record<string, string>, key = keys.get('console')) =>
  app.inject({ url: '/api/facts', query, headers: { authorization: `Bearer ${key}` } });
async function past(query: Record<string, string>) {
  const response = await ask(query);
  expect(response.statusCode).toBe(200);
  expect(response.headers['cache-control']).toBe('no-store');
  return pastSchema.parse(response.json()).facts;
}

test('gives the last facts of one signal, the newest first', async () => {
  for (const bytes of [100, 200, 300]) {
    await send(
      fact('backups.vyoh', 'gg.vyoh.backups', 'vyoh', {
        data: { databases: [{ name: 'hello', bytes }] },
      }),
    );
    await send(fact('backups.vyoh-argus', 'gg.vyoh.backups', 'vyoh-argus'));
    await send(fact('deployer.vyoh', 'gg.vyoh.deploy', 'vyoh'));
    wait(DAY);
  }

  const all = await past(nights);
  expect(all.map(({ data }) => data)).toEqual(
    [300, 200, 100].map((bytes) => ({ databases: [{ name: 'hello', bytes }] })),
  );
  expect(await past({ ...nights, most: '2' })).toEqual(all.slice(0, 2));
  expect(await past({ ...nights, subject: 'nothing' })).toEqual([]);
});

test('puts one that waited in its place, and none in the future', async () => {
  const at = (ms: number) => world.inFuture(ms);
  const deploy = (id: string, time: string) =>
    fact('deployer.vyoh', 'gg.vyoh.deploy', 'hello', { id, time });
  await send(deploy('ahead', at(DAY)));
  wait(MINUTE);
  await send(deploy('newest', at(0)));
  await send(deploy('waited', at(-HOUR)));

  const found = await past({ source: 'deployer.vyoh', type: 'gg.vyoh.deploy', subject: 'hello' });
  expect(found.map(({ id }) => id)).toEqual(['newest', 'ahead', 'waited']);
  expect(found[1]?.time).toBe(found[1]?.receivedAt);
});

test('gives 30 when nobody says how many', async () => {
  for (let at = 0; at < 31; at += 1) {
    await send(fact('backups.vyoh', 'gg.vyoh.backups', 'vyoh'));
  }
  expect(await past(nights)).toHaveLength(30);
});

test('is only for who may read the state', async () => {
  for (const name of ['prometheus', 'backups.vyoh', 'nobody']) {
    expect((await ask(nights, keys.get(name) ?? 'wrong')).statusCode).toBe(401);
    // Not even that something is missing.
    expect((await ask({}, keys.get(name) ?? 'wrong')).statusCode).toBe(401);
  }
});

test('refuses a name that no signal can have', async () => {
  expect((await ask({ ...nights, subject: 'a\0b' })).statusCode).toBe(400);
  expect((await ask({ ...nights, subject: '' })).statusCode).toBe(400);
});

test.each([
  ['0', 'too few'],
  ['101', 'too many'],
  ['1.5', 'no whole number'],
  ['all', 'no number'],
])('refuses %s as most: %s', async (most) => {
  expect((await ask({ ...nights, most })).statusCode).toBe(400);
});

test('finds them by the index, however many there are', async () => {
  const plan = await db.transaction(async (tx) => {
    await tx.execute(sql`
      insert into ${facts} (source, id, type, subject, time, received_at, outcome, data)
      select 'deployer.' || n % 40, n::text, 'gg.vyoh.deploy', 'hello', at, at, 'ok', '{}'
      from generate_series(1, 20000) n, lateral (select now() - n * interval '1 minute' as at)`);
    await tx.execute(sql`analyze ${facts}`);
    const query = { source: 'deployer.1', type: 'gg.vyoh.deploy', subject: 'hello', most: 30 };
    return tx.execute(sql`explain ${lastFacts(tx, query).getSQL()}`);
  });
  expect(JSON.stringify(plan)).toMatch(/Presorted Key.*Index Scan Backward using facts_of_signal/);
});
