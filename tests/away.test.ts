import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { buildApp } from '../src/server/app.ts';
import { repeat } from '../src/server/repeat.ts';
import { DAY, HOUR, MINUTE } from '../src/server/rules/time.ts';
import { makeSimulation } from './simulation.ts';

const world = makeSimulation();
const { fact, send, run, pass, stop, round, problems, history, signal, state } = world;
afterAll(world.close);
beforeEach(world.reset);

const backUp = (server: string, name: string) =>
  send(fact(`backups.${server}`, 'gg.vyoh.backups', server, { data: { databases: [{ name }] } }));
const restore = (ago: number) =>
  send(
    fact('deployer.vyoh-argus', 'gg.vyoh.restore', 'pulse', {
      data: { dumpedAt: world.inFuture(-ago) },
    }),
  );

describe('when pulse was away for five minutes', () => {
  test('calls nothing late, and everything is fine when it comes in', async () => {
    await stop(6 * MINUTE);

    expect(await signal('server', 'vyoh')).toMatchObject({
      state: 'unknown',
      why: 'pulse-was-away',
    });
    expect(await problems()).toEqual([]);

    await run(15);
    expect(await history()).toEqual([]);
    expect(await signal('server', 'vyoh')).toMatchObject({ state: 'fine' });
  });

  test('calls a server late after ten minutes, when it does not come back', async () => {
    await stop(6 * MINUTE);
    world.out.reporting.delete('vyoh');
    await run(10);
    expect(await problems()).toEqual([]);

    await run(1);
    expect(await problems()).toEqual(['deployer-silent vyoh']);
  });

  test('does the same for what comes once a day', async () => {
    await pass(27 * HOUR - 2 * MINUTE);
    await backUp('vyoh-argus', 'pulse');
    await stop(5 * MINUTE);
    expect(await signal('backups', 'vyoh')).toMatchObject({ state: 'unknown' });

    await run(11);
    expect(await problems()).toEqual(['late vyoh']);
  });

  test('knows what was wrong before', async () => {
    world.out.reporting.delete('vyoh');
    world.out.failing.add('hello.vyoh.gg').add('notes.vyoh.gg').add('plex.example');
    await run(8);
    expect(await problems()).toEqual(['failed plex.example', 'server-down vyoh']);

    await stop(5 * MINUTE);
    expect(await problems()).toEqual(['failed plex.example', 'server-down vyoh']);
    await run(15);
    expect(await problems()).toEqual(['failed plex.example', 'server-down vyoh']);
    expect(await history()).toHaveLength(2);
  });

  test('sees it as well when it was away twice', async () => {
    await stop(6 * MINUTE);
    await run(2);
    await stop(6 * MINUTE);
    await run(15);

    expect(await history()).toEqual([]);
  });
});

describe('when pulse was away for a day', () => {
  test('says since when, and does not know what did not come', async () => {
    await pass(3 * HOUR);
    const since = world.now().toISOString();
    await stop(DAY + HOUR);

    const [away] = (await state()).problems;
    expect(away).toMatchObject({
      kind: 'pulse-was-away',
      since,
      openedAt: world.now().toISOString(),
    });
    expect(await signal('backups', 'vyoh')).toMatchObject({
      state: 'unknown',
      why: 'pulse-was-away',
      since,
    });

    // Both backups come in a few minutes later, as their senders kept them.
    await run(3);
    await backUp('vyoh', 'hello');
    await backUp('vyoh-argus', 'pulse');
    await run(12);
    expect(await history()).toEqual(['pulse-was-away (solved)']);
  });

  test('calls it late when it still did not come 26 hours later', async () => {
    await stop(DAY + 4 * HOUR);
    await run(15);
    expect(await problems()).toEqual(['pulse-was-away']);
    expect((await state()).problems[0]?.parts.map(({ source }) => source)).toEqual([
      'backups.vyoh',
      'backups.vyoh-argus',
    ]);

    await pass(25 * HOUR);
    expect(await problems()).toEqual(['pulse-was-away']);
    await pass(HOUR);
    expect(await problems()).toEqual(['late vyoh', 'late vyoh-argus']);
  });

  test('calls a server late after ten minutes: its reports are not lost', async () => {
    await stop(DAY);
    world.out.reporting.delete('vyoh');
    await run(11);

    expect(await problems()).toContain('deployer-silent vyoh');
  });

  test('calls what is due after that late as usual', async () => {
    await stop(2 * HOUR);
    await run(15);
    await pass(25 * HOUR);

    expect((await problems()).sort()).toEqual(['late vyoh', 'late vyoh-argus']);
  });
});

describe('a restored database', () => {
  test('has lost facts, also when the dump was made just before', async () => {
    await pass(26 * HOUR);
    await restore(10 * MINUTE);
    await round();
    expect(await problems()).toEqual(['pulse-was-restored']);

    await pass(2 * HOUR);
    expect(await signal('backups', 'vyoh')).toMatchObject({ state: 'late' });
  });

  test('knows again what a sender says once more', async () => {
    const deploy = (name: string) =>
      fact('deployer.vyoh', 'gg.vyoh.deploy', name, { id: name, time: world.inFuture(0) });
    const older = { ...deploy('hello'), id: 'older', time: world.inFuture(-MINUTE) };
    await send(older);
    const sent = [deploy('hello'), deploy('notes')];
    for (const each of sent) await send(each);
    await run(1);
    await restore(MINUTE / 2);
    await round();
    const why = 'pulse-was-restored';
    expect(await signal('deploy', 'hello')).toMatchObject({ state: 'unknown', why });

    // One that is not the newest says nothing.
    expect(await send(older)).toMatchObject({ duplicate: true });
    await run(1);
    expect(await signal('deploy', 'hello')).toMatchObject({ state: 'unknown', why });

    for (const each of sent) expect(await send(each)).toMatchObject({ duplicate: true });
    await run(11);

    expect(await signal('deploy', 'hello')).toMatchObject({ state: 'fine' });
    expect(await history()).toEqual(['pulse-was-restored (solved)']);
  });

  test('is one problem with the time that pulse was away for it', async () => {
    await stop(3 * HOUR);
    expect(await problems()).toEqual(['pulse-was-away']);
    await restore(3 * HOUR);
    await run(1);

    expect(await problems()).toEqual(['pulse-was-restored']);
    expect(await history()).toHaveLength(1);
  });
});

test('after hours cut off, pulse says since when', async () => {
  const all = ['hello.vyoh.gg', 'notes.vyoh.gg', 'plex.example', 'requests.example'];
  for (const address of [...all, 'elsewhere.example']) world.out.failing.add(address);
  world.out.reporting.clear();
  await run(65);
  expect(await problems()).toEqual(['cut-off']);

  world.out.failing.clear();
  world.out.reporting.add('vyoh').add('vyoh-argus');
  await run(1);
  expect(await problems()).toEqual(['pulse-was-cut-off']);
  await run(12);
  expect(await history()).toEqual(['cut-off (solved)', 'pulse-was-cut-off (solved)']);
});

describe('the rounds', () => {
  afterEach(() => vi.unstubAllEnvs());

  async function startedHub() {
    const app = buildApp({ logger: false, lists: world.lists, now: world.now, hasRounds: true });
    await app.ready();
    // Waits for a round that is under way.
    await app.close();
  }

  test('begin right after the start', async () => {
    world.wait(10 * MINUTE);
    await startedHub();

    expect((await state()).lastRoundAt).toBe(world.now().toISOString());
  });

  test('go on after one that failed, and stop when the server does', async () => {
    let count = 0;
    const app = buildApp({ logger: false, lists: world.lists });
    app.register(
      repeat({
        name: 'a round',
        pause: 5,
        do: async () => {
          count += 1;
          if (count === 2) throw new Error('the database went away');
        },
      }),
    );
    await app.ready();
    await vi.waitFor(() => expect(count).toBeGreaterThan(3));
    await app.close();

    const then = count;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(count).toBe(then);
  });

  test('do not run in the check of a new version', async () => {
    const before = (await state()).lastRoundAt;
    world.wait(10 * MINUTE);
    vi.stubEnv('DEPLOY_CHECK', 'true');
    await startedHub();

    expect((await state()).lastRoundAt).toBe(before);
    expect(await history()).toEqual([]);
  });
});
