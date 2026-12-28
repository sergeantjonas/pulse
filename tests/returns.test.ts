import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import type { Fact } from '../src/contract/fact.ts';
import { gaps } from '../src/server/db/schema.ts';
import { DAY, HOUR, MINUTE } from '../src/server/rules/time.ts';
import { makeSimulation } from './simulation.ts';

// What happens when something comes back, or when one cause follows another.

const world = makeSimulation();
const { fact, send, run, pass, stop, round, wait, problems, history, signal, state } = world;
afterAll(world.close);
beforeEach(world.reset);

const VYOH = ['hello.vyoh.gg', 'notes.vyoh.gg'];
const ELSEWHERE = ['plex.example', 'requests.example', 'elsewhere.example'];
const breakSites = (...addresses: string[]) => {
  for (const address of addresses) world.out.failing.add(address);
};
const repairSites = () => world.out.failing.clear();
const failed = (type: Fact['type'], subject: string) =>
  send(
    fact('deployer.vyoh', type, subject, { data: { outcome: 'failed', text: 'it did not start' } }),
  );

test('a project that moved to the other server says nothing about the old one', async () => {
  world.out.reporting.delete('vyoh');
  breakSites(...VYOH);
  await run(7);
  expect(await problems()).toEqual(['server-down vyoh']);

  world.out.projects['vyoh-argus'] = ['hello', 'pulse', 'console'];
  world.out.failing.delete('hello.vyoh.gg');
  await run(10);

  expect(await history()).toEqual(['server-down vyoh']);
});

describe('a server that reboots', () => {
  test.each([3, 4, 6, 20])('for %i minutes leaves nothing behind', async (minutes) => {
    world.out.reporting.delete('vyoh');
    breakSites(...VYOH);
    await run(minutes);
    // Its deployer is there first.
    world.out.reporting.add('vyoh');
    await run(1);
    repairSites();
    await run(15);

    expect(await history()).toEqual(minutes < 5 ? [] : ['server-down vyoh (solved)']);
  });

  test('and falls silent again is noticed as fast as the first time', async () => {
    world.out.reporting.delete('vyoh');
    await run(7);
    world.out.reporting.add('vyoh');
    await run(1);
    world.out.reporting.delete('vyoh');
    await run(6);

    expect(await problems()).toEqual(['deployer-silent vyoh']);
  });
});

test('sites that were down take part in the problem of their server', async () => {
  breakSites(...VYOH);
  await run(5);
  world.out.reporting.delete('vyoh');
  await run(7);

  expect(await history()).toEqual(['sites-down vyoh (part)', 'server-down vyoh']);
});

test('a server that dies while pulse is away is one problem', async () => {
  world.out.reporting.delete('vyoh');
  breakSites(...VYOH);
  await stop(20 * MINUTE);
  await run(15);

  expect(await history()).toEqual(['server-down vyoh']);
});

test('a server that dies while pulse is cut off is one problem after it', async () => {
  world.out.reporting.clear();
  breakSites(...VYOH, ...ELSEWHERE);
  await run(20);
  world.out.reporting.add('vyoh-argus');
  for (const address of ELSEWHERE) world.out.failing.delete(address);
  await run(15);

  expect(await history()).toEqual(['cut-off (solved)', 'server-down vyoh']);
});

test('one that starts again and again still finds what is wrong', async () => {
  world.out.reporting.delete('vyoh');
  breakSites(...VYOH, 'plex.example');
  for (let times = 0; times < 12; times += 1) {
    await stop(1.5 * MINUTE);
    await run(1);
  }

  expect(await problems()).toEqual(
    expect.arrayContaining(['server-down vyoh', 'failed plex.example']),
  );
});

test('a site stays part of the deploy that it went down with, also after a stop', async () => {
  breakSites('hello.vyoh.gg');
  await run(1);
  await failed('gg.vyoh.deploy', 'hello');
  await run(30);
  await stop(10 * MINUTE);
  await run(15);

  expect(await history()).toEqual(['failed hello']);
  expect((await state()).problems[0]?.parts).toHaveLength(2);
});

test('a site is in one problem at a time, also when its server dies after a failed deploy', async () => {
  breakSites('hello.vyoh.gg');
  await run(1);
  await failed('gg.vyoh.deploy', 'hello');
  await run(4);
  world.out.reporting.delete('vyoh');
  breakSites(...VYOH);
  await run(8);

  const parts = (await state()).problems.map((one) => [one.kind, one.parts.map((p) => p.subject)]);
  expect(parts).toEqual([
    ['failed', ['hello']],
    ['server-down', ['vyoh', ...VYOH]],
  ]);

  // The deploy still explains it when the server is back.
  world.out.reporting.add('vyoh');
  world.out.failing.delete('notes.vyoh.gg');
  await run(10);
  expect(await problems()).toEqual(['failed hello']);
});

test('nothing arrives, and then pulse is cut off: the first is not solved by that', async () => {
  world.out.reporting.clear();
  await run(8);
  breakSites(...VYOH, ...ELSEWHERE);
  await run(5);
  expect(await problems()).toEqual(['nothing-arrives', 'cut-off']);

  repairSites();
  world.out.reporting.add('vyoh').add('vyoh-argus');
  await run(15);
  expect(await history()).toEqual(['nothing-arrives (solved)', 'cut-off (solved)']);
});

test('what did not come while nothing arrived is told, and not only unknown', async () => {
  await send(
    fact('backups.vyoh', 'gg.vyoh.backups', 'vyoh', { data: { nextBefore: world.inFuture(HOUR) } }),
  );
  world.out.reporting.clear();
  await run(100);
  world.out.reporting.add('vyoh').add('vyoh-argus');
  await run(9);
  expect(await history()).toEqual(['nothing-arrives (solved)']);

  await run(3);
  expect(await problems()).toEqual(['nothing-arrived']);
  expect(await signal('backups', 'vyoh')).toMatchObject({
    state: 'unknown',
    why: 'nothing-arrived',
  });
  await pass(26 * HOUR);
  expect(await problems()).toContain('late vyoh');
});

test('after a restore, what only comes when it changes is unknown for a day', async () => {
  await send(fact('deployer.vyoh', 'gg.vyoh.deploy', 'hello'));
  await run(10);
  await send(
    fact('deployer.vyoh-argus', 'gg.vyoh.restore', 'pulse', {
      data: { dumpedAt: world.inFuture(-5 * MINUTE) },
    }),
  );
  await run(1);
  expect(await signal('deploy', 'hello')).toMatchObject({
    state: 'unknown',
    why: 'pulse-was-restored',
    fact: { outcome: 'ok' },
  });
  expect(await problems()).toEqual(['pulse-was-restored']);

  await send(fact('deployer.vyoh', 'gg.vyoh.deploy', 'hello'));
  await round();
  expect(await signal('deploy', 'hello')).toMatchObject({ state: 'fine' });
});

test('one report without a database does not start its 26 hours again', async () => {
  world.out.databases.vyoh = ['hello', 'forgotten'];
  await run(1);
  await pass(25 * HOUR);
  world.out.databases.vyoh = [];
  await run(1);
  world.out.databases.vyoh = ['hello', 'forgotten'];
  await run(1);
  await send(
    fact('backups.vyoh', 'gg.vyoh.backups', 'vyoh', { data: { databases: [{ name: 'hello' }] } }),
  );
  await pass(2 * HOUR);

  expect(await problems()).toContain('database-without-backup forgotten');
});

test('a sender whose first fact is a failure stays one problem', async () => {
  for (const table of world.tables) await world.db.delete(table as never);
  await round();
  await pass(27 * HOUR);
  expect(await history()).toEqual(['late', 'late']);

  await failedBackup();
  await round();
  expect((await history()).filter((one) => one.includes('solved'))).toEqual([]);
  expect(await problems()).toContain('failed vyoh');
});

const failedBackup = () =>
  send(
    fact('backups.vyoh', 'gg.vyoh.backups', 'vyoh', {
      data: { outcome: 'failed', text: 'the disk is full' },
    }),
  );

test('a clock of pulse that jumps back does not make it deaf', async () => {
  await pass(2 * HOUR);
  wait(-HOUR);
  await run(1);

  expect((await signal('server', 'vyoh')).fact?.receivedAt).toBe(world.now().toISOString());
});

test('a night that is late, fails and is done again is one problem', async () => {
  await pass(DAY + 4 * HOUR);
  await failedBackup();
  await run(3);
  await send(
    fact('backups.vyoh', 'gg.vyoh.backups', 'vyoh', { data: { databases: [{ name: 'hello' }] } }),
  );
  await round();

  expect((await history()).filter((one) => !one.includes('argus'))).toEqual([
    'failed vyoh (solved)',
  ]);
});

test('a problem on one server does not explain a site on the other', async () => {
  await failed('gg.vyoh.container', 'hello/app');
  await run(1);
  world.out.reporting.delete('vyoh');
  breakSites('notes.vyoh.gg');
  world.out.projects['vyoh-argus'] = ['hello', 'pulse', 'console'];
  await run(10);
  breakSites('hello.vyoh.gg');
  await run(8);

  expect(await problems()).toContain('failed hello.vyoh.gg');
});

test('a database that is removed on purpose is no problem', async () => {
  world.out.databases.vyoh = ['hello', 'old'];
  await run(1);
  const night = (...names: string[]) =>
    send(
      fact('backups.vyoh', 'gg.vyoh.backups', 'vyoh', {
        data: { databases: names.map((name) => ({ name })) },
      }),
    );
  await night('hello', 'old');
  await pass(12 * HOUR);
  world.out.databases.vyoh = ['hello'];
  await run(1);
  await pass(12 * HOUR);
  await night('hello');
  for (let hours = 0; hours < 20; hours += 2) await pass(2 * HOUR);

  expect((await history()).filter((one) => one.includes('old'))).toEqual([]);
});

test('a project that both servers name for a moment does not jump between them', async () => {
  breakSites(...VYOH);
  await run(5);
  world.out.projects['vyoh-argus'] = ['hello', 'pulse', 'console'];
  await run(10);

  expect((await history()).length).toBeLessThanOrEqual(3);
});

test('a server that comes back right after pulse has the time to catch up', async () => {
  await send(
    fact('backups.vyoh', 'gg.vyoh.backups', 'vyoh', {
      data: { nextBefore: world.inFuture(8 * MINUTE), databases: [{ name: 'hello' }] },
    }),
  );
  world.out.reporting.delete('vyoh');
  await run(60);
  await stop(1.5 * MINUTE);
  world.out.reporting.add('vyoh');
  await run(9);

  expect(await history()).toEqual(['deployer-silent vyoh (solved)']);
});

test('reports that come in while pulse is cut off are noted once', async () => {
  world.out.reporting.clear();
  await run(8);
  breakSites(...VYOH, ...ELSEWHERE);
  await run(6);
  world.out.reporting.add('vyoh').add('vyoh-argus');
  await run(10);
  repairSites();
  await run(2);

  const rows = await world.db.select().from(gaps).where(eq(gaps.reason, 'nothing-arrived'));
  expect(rows).toHaveLength(1);
});
