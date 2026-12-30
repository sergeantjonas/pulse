import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import type { Fact } from '../src/contract/fact.ts';
import * as tables from '../src/server/db/schema.ts';
import { DAY, HOUR, MINUTE, SECOND } from '../src/server/rules/time.ts';
import { makeSimulation } from './simulation.ts';

const world = makeSimulation();
const { fact, send, run, pass, round, wait, problems, history, signal, state } = world;
afterAll(world.close);
beforeEach(world.reset);

const VYOH = ['hello.vyoh.gg', 'notes.vyoh.gg'];
const ARGUS = ['pulse.vyoh.gg', 'console.vyoh.gg'];
const ELSEWHERE = ['plex.example', 'requests.example', 'elsewhere.example'];

const breakSites = (...addresses: string[]) => {
  for (const address of addresses) world.out.failing.add(address);
};
const repairSites = (...addresses: string[]) => {
  for (const address of addresses) world.out.failing.delete(address);
};
const failed = (type: Fact['type'], subject: string) =>
  send(
    fact('deployer.vyoh', type, subject, { data: { outcome: 'failed', text: 'it did not start' } }),
  );
const good = (type: Fact['type'], subject: string) => send(fact('deployer.vyoh', type, subject));
const backUp = (server: string, name: string) =>
  send(fact(`backups.${server}`, 'gg.vyoh.backups', server, { data: { databases: [{ name }] } }));
const partsOf = async (kind: string) =>
  (await state()).problems
    .find((problem) => problem.kind === kind)
    ?.parts.map(({ subject }) => subject)
    .sort();

describe('a site', () => {
  test('is down after three checks in a row, and up after one', async () => {
    breakSites('hello.vyoh.gg');
    await run(2);
    expect(await problems()).toEqual([]);
    expect(await signal('site', 'hello.vyoh.gg')).toMatchObject({ state: 'fine' });

    await run(1);
    expect(await problems()).toEqual(['failed hello.vyoh.gg']);

    repairSites('hello.vyoh.gg');
    await run(1);
    expect(await problems()).toEqual([]);
    expect(await history()).toEqual(['failed hello.vyoh.gg (solved)']);
  });

  test('that fails now and then is not down', async () => {
    for (let round = 0; round < 4; round += 1) {
      breakSites('hello.vyoh.gg');
      await run(2);
      repairSites('hello.vyoh.gg');
      await run(1);
    }

    expect(await history()).toEqual([]);
  });

  test('is part of the problem of a container of its project, and its own after that', async () => {
    breakSites('hello.vyoh.gg');
    await run(3);
    await failed('gg.vyoh.container', 'hello/app');
    await run(2);
    expect(await problems()).toEqual(['failed hello/app']);
    expect(await partsOf('failed')).toEqual(['hello.vyoh.gg', 'hello/app']);
    expect(await history()).toEqual(['failed hello.vyoh.gg (part)', 'failed hello/app']);

    await good('gg.vyoh.container', 'hello/app');
    await run(1);
    expect(await problems()).toEqual(['failed hello.vyoh.gg']);
  });

  test('is part of the problem of a deploy that it went down with', async () => {
    breakSites('hello.vyoh.gg');
    await run(1);
    await failed('gg.vyoh.deploy', 'hello');
    await run(5);

    expect(await history()).toEqual(['failed hello']);
  });

  test('that goes down hours after a failed deploy is a problem of its own', async () => {
    await failed('gg.vyoh.deploy', 'hello');
    await run(1);
    await pass(3 * HOUR);
    breakSites('hello.vyoh.gg');
    await run(4);

    expect(await problems()).toEqual(['failed hello', 'failed hello.vyoh.gg']);
  });

  test('is not part of the problem of another project', async () => {
    await failed('gg.vyoh.container', 'notes/app');
    breakSites('hello.vyoh.gg');
    await run(4);

    expect(await problems()).toEqual(['failed notes/app', 'failed hello.vyoh.gg']);
  });
});

describe('several sites', () => {
  test('of one server are one problem, when that server still reports', async () => {
    breakSites(...VYOH);
    await run(6);

    expect(await history()).toEqual(['sites-down vyoh']);
    expect(await partsOf('sites-down')).toEqual(VYOH);

    repairSites('hello.vyoh.gg');
    await run(1);
    expect(await problems()).toEqual(['failed notes.vyoh.gg']);
  });

  test('of one server are one problem, also when they go down a minute apart', async () => {
    breakSites('hello.vyoh.gg');
    await run(1);
    breakSites('notes.vyoh.gg');
    await run(6);

    expect(await history()).toEqual(['sites-down vyoh']);
  });

  test('of one group are one problem', async () => {
    breakSites('plex.example', 'requests.example');
    await run(6);

    expect(await history()).toEqual(['group-down media']);
    expect(await partsOf('group-down')).toEqual(['plex.example', 'requests.example']);
  });

  test('of one server are over when one answers, and not when nobody looks', async () => {
    breakSites(...VYOH);
    await run(6);
    world.out.isChecking = false;
    await run(6);
    world.out.projects.vyoh = ['hello'];
    await run(3);
    expect(await problems()).toContain('sites-down vyoh');

    world.out.isChecking = true;
    repairSites('hello.vyoh.gg');
    await run(2);
    expect(await problems()).toEqual([]);
    expect(await history()).toContain('sites-down vyoh (solved)');
  });

  test('of one group are part of the one that is left, when that is down', async () => {
    const { sites } = world.lists;
    breakSites('plex.example', 'requests.example');
    await run(6);
    world.lists.sites = sites.filter(({ address }) => address !== 'requests.example');
    await run(3);
    world.lists.sites = sites;

    expect(await history()).toEqual(['group-down media (part)', 'failed plex.example']);
  });

  test('of different places are problems of their own', async () => {
    breakSites('plex.example', 'hello.vyoh.gg');
    await run(6);

    expect(await problems()).toEqual(['failed hello.vyoh.gg', 'failed plex.example']);
  });
});

test('a group on one server that is down is the problem of the server', async () => {
  const other = makeSimulation({
    sites: [
      { address: 'hello.vyoh.gg', server: 'vyoh', group: 'media' },
      { address: 'plex.example', group: 'media' },
      { address: 'elsewhere.example' },
    ],
  });
  await other.reset();
  for (const address of [...VYOH, 'plex.example']) other.out.failing.add(address);
  await other.run(6);

  expect(await other.history()).toEqual(['sites-down vyoh']);
  await other.close();
});

describe('a server that is silent', () => {
  test('is one problem, with its sites and without what it reports', async () => {
    await failed('gg.vyoh.container', 'hello/app');
    await good('gg.vyoh.container', 'hello/app');
    world.out.reporting.delete('vyoh');
    breakSites(...VYOH);
    await run(4);
    expect(await history()).toEqual([]);

    await run(4);
    expect(await history()).toEqual(['server-down vyoh']);
    expect(await partsOf('server-down')).toEqual([...VYOH, 'vyoh']);
    expect(await signal('container', 'hello/app')).toMatchObject({
      state: 'unknown',
      why: 'server-silent',
      // What was known last.
      fact: { outcome: 'ok' },
    });

    // The night passes, and its backups do not come.
    await pass(30 * HOUR);
    await backUp('vyoh-argus', 'pulse');
    await run(1);
    expect(await problems()).toEqual(['server-down vyoh']);
  });

  test('whose sites answer has only lost its deployer', async () => {
    world.out.reporting.delete('vyoh');
    await run(7);

    expect(await history()).toEqual(['deployer-silent vyoh']);

    // A site that goes down then is not explained by that.
    breakSites('hello.vyoh.gg');
    await run(4);
    expect(await problems()).toEqual(['deployer-silent vyoh', 'failed hello.vyoh.gg']);
  });

  test('comes back without a problem for what is still on its way', async () => {
    world.out.reporting.delete('vyoh');
    breakSites(...VYOH);
    await pass(30 * HOUR);
    await run(6);
    await backUp('vyoh-argus', 'pulse');
    expect(await problems()).toContain('server-down vyoh');
    const before = (await history()).length;

    // The deployer is there before the sites, and those before the backups.
    world.out.reporting.add('vyoh');
    await run(2);
    repairSites(...VYOH);
    await run(3);
    await backUp('vyoh', 'hello');
    await run(15);

    expect(
      (await problems()).filter((one) => one.includes('vyoh') && !one.includes('argus')),
    ).toEqual([]);
    expect(await history()).toHaveLength(before);
  });

  test('comes back, and what still does not come is late ten minutes later', async () => {
    world.out.reporting.delete('vyoh');
    await pass(26 * HOUR);
    await run(6);
    await pass(2 * HOUR);
    world.out.reporting.add('vyoh');
    await run(10);
    expect(await problems()).not.toContain('late vyoh');
    expect(await signal('backups', 'vyoh')).toMatchObject({ why: 'server-was-silent' });

    await run(2);
    expect(await problems()).toContain('late vyoh');
  });

  test('keeps a problem open that was there before', async () => {
    await failed('gg.vyoh.deploy', 'hello');
    await round();
    world.out.reporting.delete('vyoh');
    await run(7);

    expect(await problems()).toEqual(['failed hello', 'deployer-silent vyoh']);
  });

  test('can still have a backup that reports', async () => {
    world.out.reporting.delete('vyoh');
    await run(7);
    const data = { outcome: 'failed', text: 'the disk is full' } as const;
    await send(fact('backups.vyoh', 'gg.vyoh.backups', 'vyoh', { data }));
    await round();

    expect(await problems()).toEqual(['deployer-silent vyoh', 'failed vyoh']);
  });

  test('does not hide a site that goes down later behind what was wrong before', async () => {
    await failed('gg.vyoh.container', 'hello/app');
    await run(1);
    world.out.reporting.delete('vyoh');
    await run(10);
    breakSites('hello.vyoh.gg');
    await run(4);
    expect(await problems()).toEqual([
      'failed hello/app',
      'deployer-silent vyoh',
      'failed hello.vyoh.gg',
    ]);

    // Once it reports again, the container explains it after all.
    world.out.reporting.add('vyoh');
    await run(5);
    expect(await problems()).toEqual(['failed hello/app']);
  });

  test('does not hide a site that came back, and goes down once more', async () => {
    await failed('gg.vyoh.container', 'hello/app');
    breakSites('hello.vyoh.gg');
    await run(5);
    expect(await partsOf('failed')).toEqual(['hello.vyoh.gg', 'hello/app']);
    world.out.reporting.delete('vyoh');
    await run(10);
    expect(await problems()).toEqual(['failed hello/app', 'deployer-silent vyoh']);

    repairSites('hello.vyoh.gg');
    await run(20);
    breakSites('hello.vyoh.gg');
    await run(4);
    expect(await problems()).toContain('failed hello.vyoh.gg');
  });

  test('explains what became late just before that was certain', async () => {
    await send(
      fact('backups.vyoh', 'gg.vyoh.backups', 'vyoh', {
        data: { nextBefore: world.inFuture(4 * MINUTE) },
      }),
    );
    world.out.reporting.delete('vyoh');
    await run(8);

    expect(await history()).toEqual(['deployer-silent vyoh']);
  });
});

describe('when nothing reaches pulse', () => {
  test('that is one problem, also with the sites of its own server', async () => {
    world.out.reporting.clear();
    breakSites(...ARGUS);
    await run(9);

    expect(await history()).toEqual(['nothing-arrives']);
    expect(await partsOf('nothing-arrives')).toEqual([...ARGUS, 'vyoh', 'vyoh-argus'].sort());

    // They come back one after the other.
    world.out.reporting.add('vyoh-argus');
    repairSites(...ARGUS);
    await run(1);
    world.out.reporting.add('vyoh');
    await run(15);
    expect(await history()).toEqual(['nothing-arrives (solved)']);
  });

  test('that is one problem, also when the last reports were half a minute apart', async () => {
    world.out.reporting.delete('vyoh');
    wait(30 * SECOND);
    await round();
    await run(1);
    world.out.reporting.clear();
    await run(9);

    expect(await history()).toEqual(['nothing-arrives']);
  });

  test('a server that does not answer either is down', async () => {
    world.out.reporting.clear();
    breakSites(...VYOH);
    await run(9);

    expect(await problems()).toEqual(['server-down vyoh', 'deployer-silent vyoh-argus']);
  });

  test('that is part of the only server that is left on the list', async () => {
    const { senders } = world.lists;
    world.out.reporting.clear();
    await run(9);
    world.lists.senders = senders.filter(({ server }) => server !== 'vyoh');
    await run(3);
    world.lists.senders = senders;

    expect(await history()).toEqual(['nothing-arrives (part)', 'deployer-silent vyoh-argus']);
  });

  test('a server that was silent before becomes part of it', async () => {
    world.out.reporting.delete('vyoh');
    await run(10);
    world.out.reporting.clear();
    await run(8);

    expect(await history()).toEqual(['deployer-silent vyoh (part)', 'nothing-arrives']);
    const [part, whole] = await world.db
      .select()
      .from(tables.problems)
      .orderBy(tables.problems.openedAt);
    expect(part?.partOf).toBe(whole?.id);
  });
});

describe('when pulse is cut off', () => {
  test('that is one problem, and it says nothing about the rest', async () => {
    world.out.reporting.clear();
    breakSites(...VYOH, ...ELSEWHERE);
    await run(20);

    expect(await history()).toEqual(['cut-off']);
    expect(await signal('site', 'hello.vyoh.gg')).toMatchObject({
      state: 'unknown',
      why: 'cut-off',
    });
    expect(await signal('server', 'vyoh')).toMatchObject({ state: 'unknown', why: 'cut-off' });

    world.out.reporting.add('vyoh').add('vyoh-argus');
    repairSites(...VYOH, ...ELSEWHERE);
    await run(15);
    expect(await history()).toEqual(['cut-off (solved)']);
  });

  test('a site that was down already does not make others wait or fail', async () => {
    breakSites('elsewhere.example');
    await run(5);
    world.out.reporting.clear();
    breakSites(...VYOH, ...ELSEWHERE);
    await run(10);
    expect(await problems()).toEqual(['failed elsewhere.example', 'cut-off']);

    world.out.reporting.add('vyoh').add('vyoh-argus');
    repairSites(...VYOH, 'plex.example', 'requests.example');
    await run(15);
    expect(await problems()).toEqual(['failed elsewhere.example']);
    expect(await history()).toHaveLength(2);
  });

  test('what is wrong after it opens then', async () => {
    world.out.reporting.clear();
    breakSites(...VYOH, ...ELSEWHERE);
    await run(10);
    world.out.reporting.add('vyoh').add('vyoh-argus');
    repairSites(...VYOH, 'plex.example', 'requests.example');
    await run(6);

    expect(await problems()).toEqual(['failed elsewhere.example']);
  });
});

describe('a certificate that was not renewed', () => {
  const certify = async (serial: string, left: number) => {
    for (const address of VYOH) await world.certify(address, serial, left);
  };

  test('is one problem for its sites, and solved with the next one', async () => {
    await certify('one', 0.26);
    await run(1);
    expect(await history()).toEqual([]);
    await certify('one', 0.24);
    await run(1);
    expect(await partsOf('certificate-runs-out')).toEqual(VYOH);

    // One site has the new one already.
    await world.certify('hello.vyoh.gg', 'two', 1);
    await run(1);
    expect(await partsOf('certificate-runs-out')).toEqual(['notes.vyoh.gg']);
    await certify('two', 1);
    await run(1);
    expect(await history()).toEqual(['certificate-runs-out notes.vyoh.gg (solved)']);
  });

  test('stays a problem while a restore leaves nobody sure of it', async () => {
    await certify('one', 0.1);
    await run(5);
    await send(
      fact('deployer.vyoh-argus', 'gg.vyoh.restore', 'pulse', {
        data: { dumpedAt: world.inFuture(-MINUTE) },
      }),
    );
    await run(5);
    expect(await signal('certificate', 'hello.vyoh.gg')).toMatchObject({ state: 'unknown' });
    expect(await problems()).toContain('certificate-runs-out hello.vyoh.gg');
  });
});

test('checks that no longer happen are one problem', async () => {
  world.out.isChecking = false;
  await run(6);

  expect(await history()).toEqual(['checks-late']);
  world.out.isChecking = true;
  await run(1);
  expect(await problems()).toEqual([]);
});

test('a day in which one deploy fails is one problem', async () => {
  await failed('gg.vyoh.deploy', 'hello');
  await run(10);
  await pass(DAY);
  await good('gg.vyoh.deploy', 'hello');
  await run(5);

  expect(await history()).toEqual(['failed hello (solved)']);
});
