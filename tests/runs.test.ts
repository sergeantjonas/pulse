import { afterAll, beforeEach, expect, test } from 'vitest';
import { runsSchema } from '../src/contract/runs.ts';
import { facts, signals } from '../src/server/db/schema.ts';
import { recordTogether } from '../src/server/record.ts';
import { CERTIFICATE, COLLECTOR, DISK, OWN_SOURCE, SITE } from '../src/server/rules/fact.ts';
import { DAY, HOUR } from '../src/server/rules/time.ts';
import { makeWorld } from './world.ts';

const world = makeWorld();
const { app, db, fact, keys, send, wait } = world;
afterAll(world.close);
beforeEach(async () => {
  for (const table of [facts, signals]) await db.delete(table);
});

const ask = (key = keys.get('console')) =>
  app.inject({ url: '/api/runs', headers: { authorization: `Bearer ${key}` } });
async function runs() {
  const response = await ask();
  expect(response.statusCode).toBe(200);
  expect(response.headers['cache-control']).toBe('no-store');
  return runsSchema.parse(response.json()).runs;
}

test('gives the deploys and the jobs, the newest first', async () => {
  const forget = world.addSender('update-bot');
  await send(fact('update-bot', 'gg.vyoh.update-bot', 'vyoh-updates'));
  forget();
  wait(HOUR);
  const databases = [{ name: 'hello', bytes: 100 }];
  await send(fact('backups.vyoh', 'gg.vyoh.backups', 'vyoh', { data: { databases } }));
  wait(HOUR);
  const said = { outcome: 'failed', text: 'it did not start', deployNumber: 7 } as const;
  await send(fact('deployer.vyoh', 'gg.vyoh.deploy', 'hello', { data: said }));

  const [deploy, night, bot] = await runs();
  expect(deploy).toEqual({
    ...{ source: 'deployer.vyoh', type: 'gg.vyoh.deploy', subject: 'hello', server: 'vyoh' },
    ...{ time: world.now().toISOString(), outcome: 'failed', text: 'it did not start' },
    ...{ deployNumber: 7, databases: null },
  });
  expect(night).toMatchObject({ type: 'gg.vyoh.backups', deployNumber: null, databases });
  // It has left the list, and what it did stays.
  expect(bot).toMatchObject({ type: 'gg.vyoh.update-bot', server: null });
});

test('leaves out how something is, and what a deployer says of a site that was live', async () => {
  await send(fact('deployer.vyoh', 'gg.vyoh.server', 'vyoh'));
  await send(fact('deployer.vyoh', 'gg.vyoh.container', 'hello/app'));
  for (const result of ['live', 'down', 'back']) {
    await send(fact('deployer.vyoh', 'gg.vyoh.deploy', 'hello', { data: { result } }));
  }
  // Every hour, so in a month there would be 720.
  const forget = world.addSender('prism');
  await send(fact('prism', 'gg.vyoh.collecting', 'prism'));
  forget();
  const own = [SITE, CERTIFICATE, DISK, COLLECTOR].map((type) => ({
    ...{ source: OWN_SOURCE, id: type, type, subject: 'vyoh', time: world.now() },
    ...{ outcome: 'ok' as const, nextBefore: null, text: null, data: {} },
  }));
  await recordTogether(db as never, world.lists, own, world.now());

  expect((await runs()).map(({ type }) => type)).toEqual(['gg.vyoh.deploy']);
});

test('goes back 30 days, by when it happened', async () => {
  await send(fact('deployer.vyoh', 'gg.vyoh.deploy', 'old'));
  wait(DAY);
  await send(fact('deployer.vyoh', 'gg.vyoh.deploy', 'first'));
  wait(30 * DAY - HOUR);
  const time = world.inFuture(-31 * DAY);
  await send(fact('deployer.vyoh', 'gg.vyoh.deploy', 'waited', { time }));

  expect((await runs()).map(({ subject }) => subject)).toEqual(['first']);
});

test('is only for who may read the state', async () => {
  for (const name of ['prometheus', 'backups.vyoh', 'nobody']) {
    expect((await ask(keys.get(name) ?? 'wrong')).statusCode).toBe(401);
  }
});
