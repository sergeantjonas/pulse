import { like } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { stateSchema } from '../src/contract/state.ts';
import { facts, self, signals } from '../src/server/db/schema.ts';
import { doRound } from '../src/server/round.ts';
import { DAY, HOUR, MINUTE } from '../src/server/rules/time.ts';
import { makeSimulation } from './simulation.ts';

const world = makeSimulation();
const { app, db, keys, fact, send, wait, round, run, pass, problems, signal, state } = world;
afterAll(world.close);
beforeEach(world.reset);

const backups = (change = {}) => fact('backups.vyoh', 'gg.vyoh.backups', 'vyoh', change);

test('GET /api/state answers as its contract says, with all that the sender said', async () => {
  await send(backups({ data: { databases: [{ name: 'hello', tested: true, places: ['a'] }] } }));
  await round();

  const answer = await state();

  expect(stateSchema.safeParse(answer).error).toBeUndefined();
  expect(answer.lastRoundAt).toBe(world.now().toISOString());
  expect(answer.problems).toEqual([]);
  expect(await signal('backups', 'vyoh')).toMatchObject({
    source: 'backups.vyoh',
    server: 'vyoh',
    project: null,
    state: 'fine',
    why: null,
    fact: { data: { databases: [{ name: 'hello', tested: true, places: ['a'] }] } },
  });
});

test.each([
  ['no key', undefined],
  ['the key of a sender', keys.get('deployer.vyoh')],
])('GET /api/state refuses %s', async (_, key) => {
  const headers = key === undefined ? {} : { authorization: `Bearer ${key}` };
  const response = await app.inject({ method: 'GET', url: '/api/state', headers });

  expect(response.statusCode).toBe(401);
});

test('everything is fine when everything reports', async () => {
  await run(20);

  const { signals } = await state();
  expect(new Set(signals.map((one) => one.state))).toEqual(new Set(['fine']));
  expect(await world.history()).toEqual([]);
});

test('failed: opens a problem, and the next good fact closes it', async () => {
  await send(backups({ data: { outcome: 'failed', text: 'Backblaze did not answer' } }));
  await round();

  expect(await signal('backups', 'vyoh')).toMatchObject({
    state: 'failed',
    fact: { text: 'Backblaze did not answer' },
  });
  expect(await problems()).toEqual(['failed vyoh']);

  await run(2);
  await send(backups());
  await round();
  expect(await problems()).toEqual([]);
  expect(await world.history()).toEqual(['failed vyoh (solved)']);
});

test('skipped is fine, and is not the last good time', async () => {
  const before = await signal('backups', 'vyoh');
  wait(MINUTE / 2);
  await send(backups({ data: { outcome: 'skipped', text: 'It does not run on Sunday' } }));
  await round();

  expect(await signal('backups', 'vyoh')).toMatchObject({
    state: 'fine',
    lastOkAt: before.lastOkAt,
    fact: { outcome: 'skipped', text: 'It does not run on Sunday' },
  });
  expect(await problems()).toEqual([]);
});

test('late: from the moment that nextBefore has passed, until the next good fact', async () => {
  const due = world.inFuture(2 * HOUR);
  await send(backups({ data: { nextBefore: due } }));
  await pass(2 * HOUR);
  expect(await problems()).toEqual([]);

  await run(1);
  expect(await signal('backups', 'vyoh')).toMatchObject({ state: 'late', since: due });
  expect(await problems()).toEqual(['late vyoh']);

  await send(backups());
  await round();
  expect(await problems()).toEqual([]);
});

test('a problem that turns from late into failed stays the same problem', async () => {
  await pass(28 * HOUR);
  const [late] = (await state()).problems.filter(({ server }) => server === 'vyoh');
  expect(late).toMatchObject({ kind: 'late' });

  await send(backups({ data: { outcome: 'failed', text: 'the disk is full' } }));
  await round();

  const [failed] = (await state()).problems.filter(({ server }) => server === 'vyoh');
  expect(failed).toMatchObject({ kind: 'failed', id: late?.id, openedAt: late?.openedAt });
});

test('unknown: a sender on the list that was not heard yet, and late after 26 hours', async () => {
  // The very first start: nobody has reported.
  world.out.reporting.clear();
  world.out.isChecking = false;
  for (const table of world.tables) await db.delete(table as never);
  await round();

  expect(await signal('backups', null)).toMatchObject({
    state: 'unknown',
    why: 'never-heard',
    fact: null,
  });
  await pass(26 * HOUR);
  expect(await problems()).toEqual([]);

  await run(1);
  expect(await signal('backups', null)).toMatchObject({ state: 'late', why: 'never-heard' });
  expect((await state()).problems.map(({ parts }) => parts[0]?.source).sort()).toEqual([
    'backups.vyoh',
    'backups.vyoh-argus',
    'deployer.vyoh',
    'deployer.vyoh-argus',
  ]);

  await send(backups());
  await round();
  expect((await state()).problems).toHaveLength(3);
  expect(await world.history()).toContain('late (solved)');
});

test('a clock that is wrong is a failure, and does not make the server late', async () => {
  for (let minute = 0; minute < 8; minute += 1) {
    wait(MINUTE);
    const slow = new Date(world.now().getTime() - 10 * MINUTE).getTime();
    await send(
      fact('deployer.vyoh', 'gg.vyoh.server', 'vyoh', {
        time: new Date(slow).toISOString(),
        data: { nextBefore: new Date(slow + 5 * MINUTE).toISOString() },
      }),
    );
    await db.update(self).set({ lastRoundAt: world.now() });
    await round();
  }

  expect(await signal('server', 'vyoh')).toMatchObject({ state: 'failed', why: 'clock' });
  expect(
    (await world.history()).filter((one) => one.includes('vyoh') && !one.includes('argus')),
  ).toEqual(['failed vyoh']);
});

test('a project that leaves the list takes its deploys, its containers and its site with it', async () => {
  const { out } = world;
  const failed = { data: { outcome: 'failed', text: 'it did not start' } } as const;
  await send(fact('deployer.vyoh', 'gg.vyoh.deploy', 'notes', failed));
  await send(fact('deployer.vyoh', 'gg.vyoh.container', 'notes/app', failed));
  await round();
  expect(await problems()).toEqual(['failed notes/app', 'failed notes']);

  out.projects.vyoh = ['hello'];
  out.containers.vyoh = ['hello/app', 'logs/collector'];
  await run(1);

  expect(await problems()).toEqual([]);
  expect(await world.history()).toEqual(['failed notes/app (gone)', 'failed notes (gone)']);
  const { signals } = await state();
  expect(signals.filter(({ subject }) => subject?.startsWith('notes'))).toEqual([]);
});

test('a container of no project counts too', async () => {
  const failed = { data: { outcome: 'failed', text: 'it stopped three times' } } as const;
  await send(fact('deployer.vyoh', 'gg.vyoh.container', 'logs/collector', failed));
  await run(2);

  expect(await problems()).toEqual(['failed logs/collector']);
});

test('a database without a backup is a problem after 26 hours, also of a project that left', async () => {
  const { out } = world;
  out.databases.vyoh = ['hello', 'forgotten'];
  await run(1);
  await pass(25 * HOUR);
  await send(backups({ data: { databases: [{ name: 'hello' }] } }));
  await round();
  expect(await problems()).toEqual([]);

  await pass(2 * HOUR);
  expect(await problems()).toContain('database-without-backup forgotten');

  await send(backups({ data: { databases: [{ name: 'hello' }, { name: 'forgotten' }] } }));
  await round();
  expect(await problems()).not.toContain('database-without-backup forgotten');
});

test('a night that failed is one problem, and not one for each database that it did not reach', async () => {
  await pass(DAY);
  const data = { outcome: 'failed', text: 'the disk is full', databases: [] } as const;
  await send(backups({ data }));
  await send(
    fact('backups.vyoh-argus', 'gg.vyoh.backups', 'vyoh-argus', {
      data: { databases: [{ name: 'pulse' }] },
    }),
  );
  await pass(10 * HOUR);

  expect(await problems()).toEqual(['failed vyoh']);
});

describe('a sender that is not on the list', () => {
  const without = (source: string) => ({
    ...world.lists,
    senders: world.lists.senders.filter((sender) => sender.source !== source),
  });

  test('for an hour, as after going back to an older version, is not forgotten', async () => {
    await send(backups({ data: { outcome: 'failed', text: 'the disk is full' } }));
    await round();

    await doRound(db as never, without('backups.vyoh'), world.now());
    expect(await problems()).toEqual([]);
    await round();

    expect(await problems()).toEqual(['failed vyoh']);
    expect(await world.history()).toEqual(['failed vyoh (gone)', 'failed vyoh']);
  });

  test('for two days starts again', async () => {
    await doRound(db as never, without('backups.vyoh'), world.now());
    await pass(2 * DAY);

    expect(await signal('backups', null)).toMatchObject({ state: 'unknown', why: 'never-heard' });
    expect((await state()).problems.filter(({ server }) => server === 'vyoh')).toEqual([]);
  });
});

test('a round in which nothing happened changes no row', async () => {
  world.out.failing.add('hello.vyoh.gg').add('plex.example').add('requests.example');
  await send(
    fact('deployer.vyoh', 'gg.vyoh.deploy', 'notes', { data: { outcome: 'failed', text: 'x' } }),
  );
  await run(10);
  // Postgres gives every version of a row the number of the transaction that wrote it.
  const versions = async () => {
    const { rows } = await db.$client.query(
      `select xmin::text, source || type || subject as key from signals
       union all select xmin::text, key from problems order by 2`,
    );
    return rows;
  };
  const before = await versions();

  wait(15_000);
  await round();
  expect(await problems()).toHaveLength(3);
  expect(await versions()).toEqual(before);
});

test('after half a year only what still counts is kept', async () => {
  const failed = { data: { outcome: 'failed', text: 'it did not start' } } as const;
  await send(fact('deployer.vyoh', 'gg.vyoh.deploy', 'hello', failed));
  await send(fact('deployer.vyoh', 'gg.vyoh.deploy', 'notes', failed));
  await send(fact('deployer.vyoh', 'gg.vyoh.container', 'gone/app', failed));
  await round();
  await send(fact('deployer.vyoh', 'gg.vyoh.deploy', 'notes'));
  await run(1);
  expect(await world.history()).toHaveLength(3);

  await pass(181 * DAY);

  expect(await world.history()).toContain('failed hello');
  expect((await world.history()).filter((one) => one.includes('('))).toEqual([]);
  const kept = await db.select().from(signals).where(like(signals.source, 'deployer.vyoh'));
  expect(kept.map(({ subject }) => subject).sort()).toEqual(['hello', 'notes', 'vyoh']);
  const old = await db.select().from(facts).where(like(facts.type, 'gg.vyoh.deploy'));
  expect(old).toEqual([]);
});
