import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import type { Status } from '../src/contract/status.ts';
import { buildApp } from '../src/server/app.ts';
import { outages, sites } from '../src/server/db/schema.ts';
import { DAY, HOUR, MINUTE, SECOND } from '../src/server/rules/time.ts';
import { makeSimulation } from './simulation.ts';

const EIGHT = Array.from({ length: 8 }, (_, at) => `behind-${at + 1}.example`);
const world = makeSimulation({
  sites: [
    { address: 'plex.example', group: 'media', page: { group: 'media' } },
    ...EIGHT.map((address) => ({
      address,
      group: 'media',
      page: { group: 'media', name: 'Behind Plex' },
    })),
    { address: 'network.example', onlyShowsNetwork: true },
  ],
});
const { run, stop, round, wait, now, fact, send, status, db } = world;
afterAll(world.close);
beforeEach(world.reset);

const down = (...addresses: string[]) => {
  for (const address of addresses) world.out.failing.add(address);
};
const up = (...addresses: string[]) => {
  for (const address of addresses) world.out.failing.delete(address);
};
const everything = () => [
  'plex.example',
  ...EIGHT,
  'network.example',
  ...['hello', 'notes', 'pulse', 'console'].map((name) => `${name}.vyoh.gg`),
];
const siteOf = ({ sites }: Status, name: string) => {
  const found = sites.find((one) => one.name === name);
  if (!found) throw new Error(`There is no ${name}.`);
  return found;
};
const site = async (name = 'hello.vyoh.gg') => siteOf(await status(), name);
const ago = (minutes: number) => new Date(now().getTime() - minutes * MINUTE).toISOString();

/** What has to hold in every answer, whatever happened. */
function check({ sites, gaps, checkedAt }: Status) {
  const ends = (one: { until: string | null }) => one.until ?? '9999';
  for (const [at, gap] of gaps.entries()) {
    expect(ends(gap) > gap.from).toBe(true);
    expect(at === 0 || ends(gaps[at - 1] as never) < gap.from).toBe(true);
  }
  for (const { outages, state, since } of sites) {
    for (const [at, outage] of outages.entries()) {
      expect(ends(outage) > outage.from).toBe(true);
      expect(at === 0 || ends(outages[at - 1] as never) <= outage.from).toBe(true);
      expect(gaps.some((gap) => gap.from < ends(outage) && outage.from < ends(gap))).toBe(false);
    }
    const last = outages.at(-1);
    expect(last?.until === null).toBe(state === 'down');
    if (state === 'down') expect(since).toBe(last?.from);
    expect(since <= (state === 'unknown' ? '9999' : checkedAt)).toBe(true);
  }
}

test('answers everyone, with nothing that says why', async () => {
  down('hello.vyoh.gg');
  await run(4);
  const response = await world.app.inject({ method: 'GET', url: '/api/status' });

  expect(response.headers).toMatchObject({
    'access-control-allow-origin': '*',
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
  });
  const answer: Status = response.json();
  check(answer);
  const fields = ['name', 'address', 'group', 'state', 'since', 'watchedFrom', 'outages'];
  for (const one of answer.sites) expect(Object.keys(one)).toEqual(fields);
  expect(answer).toEqual({
    now: now().toISOString(),
    checkedAt: now().toISOString(),
    groups: world.lists.page.groups,
    gaps: [],
    sites: [
      expect.objectContaining({ name: 'plex.example', address: 'plex.example', group: 'media' }),
      expect.objectContaining({ name: 'Behind Plex', address: null, group: 'media', state: 'up' }),
      {
        name: 'hello.vyoh.gg',
        address: 'hello.vyoh.gg',
        group: 'sites',
        state: 'down',
        since: ago(3),
        watchedFrom: ago(4),
        outages: [{ from: ago(3), until: null }],
      },
    ],
  });
});

describe('a project is in the answer', () => {
  const names = async () => (await status()).sites.map(({ name }) => name);

  test('when it is for users, and nobody left it out', async () => {
    // `notes` is for the owner, of `console` its deployer does not say it, and `pulse` is left out.
    expect(await names()).toEqual(['plex.example', 'Behind Plex', 'hello.vyoh.gg']);
  });

  test('from its first check on', async () => {
    world.out.projects.vyoh?.push('recipes');
    world.out.audience.recipes = 'users';
    await run(1);

    expect(await site('recipes.vyoh.gg')).toEqual({
      name: 'recipes.vyoh.gg',
      address: 'recipes.vyoh.gg',
      group: 'sites',
      state: 'up',
      since: ago(0),
      watchedFrom: ago(0),
      outages: [],
    });
  });

  test('until it leaves, and then its history goes too', async () => {
    down('hello.vyoh.gg');
    await run(5);
    const { vyoh = [] } = world.out.projects;
    world.out.projects.vyoh = vyoh.filter((name) => name !== 'hello');
    await run(1);
    expect(await names()).not.toContain('hello.vyoh.gg');
    expect(await db.select().from(outages)).toEqual([]);

    up('hello.vyoh.gg');
    world.out.projects.vyoh = vyoh;
    await run(1);
    expect(await site()).toMatchObject({ outages: [], watchedFrom: ago(0) });
  });
});

describe('"Behind Plex"', () => {
  const behind = () => site('Behind Plex');

  test('is up with one down', async () => {
    down('behind-1.example');
    await run(10);

    expect(await behind()).toMatchObject({ state: 'up', since: ago(10), outages: [] });
    expect(siteOf(await world.sites(), 'behind-1.example')).toMatchObject({ state: 'down' });
  });

  test('is down while all eight are, and from the last one on', async () => {
    down(...EIGHT.slice(1));
    await run(5);
    down('behind-1.example');
    await run(5);
    const from = ago(4);
    expect(await behind()).toMatchObject({
      state: 'down',
      since: from,
      outages: [{ from, until: null }],
    });

    up('behind-3.example');
    await run(2);
    const until = ago(1);
    expect(await behind()).toMatchObject({
      state: 'up',
      since: until,
      outages: [{ from, until }],
    });
  });

  test('is unknown with seven down and one unknown', async () => {
    const all = world.lists.sites;
    world.lists.sites = all.filter(({ address }) => address !== 'behind-8.example');
    await world.reset();
    down(...EIGHT);
    await run(5);
    world.lists.sites = all;
    // It failed once, and nobody knows yet how it is.
    await run(1);
    expect(await behind()).toMatchObject({ state: 'unknown', since: ago(0) });

    await run(2);
    expect(await behind()).toMatchObject({ state: 'down', since: ago(2), watchedFrom: ago(2) });
  });
});

describe('when nobody knows how the sites are', () => {
  /** A site that is down, so that each of these begins in an outage. */
  const fail = async () => {
    down('hello.vyoh.gg');
    await run(5);
  };

  test('because pulse is cut off, all are unknown for as long as that lasts', async () => {
    await fail();
    const from = ago(4);
    down(...everything());
    await run(6);
    const cutOff = ago(5);
    const during = await status();
    check(during);
    expect(during.gaps).toEqual([{ from: cutOff, until: null }]);
    expect(during.sites.map(({ state, since }) => [state, since])).toEqual(
      during.sites.map(() => ['unknown', cutOff]),
    );
    expect(siteOf(during, 'hello.vyoh.gg').outages).toEqual([{ from, until: cutOff }]);
    // Also what is on the server of pulse itself.
    expect(siteOf(await world.sites(), 'pulse.vyoh.gg')).toMatchObject({ state: 'unknown' });

    up(...everything());
    down('hello.vyoh.gg');
    await run(2);
    const after = await status();
    check(after);
    expect(after.gaps).toEqual([{ from: cutOff, until: ago(1) }]);
    // It is still down, and that is a new outage.
    const since = ago(1);
    expect(siteOf(after, 'hello.vyoh.gg')).toMatchObject({
      state: 'down',
      since,
      outages: [
        { from, until: cutOff },
        { from: since, until: null },
      ],
    });
    // A fine site does not begin again.
    expect(siteOf(after, 'plex.example')).toMatchObject({ state: 'up', since: ago(13) });
  });

  test('because the checks stand still while the rounds go on', async () => {
    await fail();
    const from = ago(4);
    const last = ago(0);
    world.out.isChecking = false;
    await run(3);
    expect(await site()).toMatchObject({ state: 'down' });

    await run(7);
    const during = await status();
    check(during);
    expect(during.checkedAt).toBe(last);
    expect(during.gaps).toEqual([{ from: last, until: null }]);
    expect(during.sites.every(({ state, since }) => state === 'unknown' && since === last)).toBe(
      true,
    );

    world.out.isChecking = true;
    await run(1);
    const back = ago(0);
    expect(siteOf(await status(), 'plex.example')).toMatchObject({ state: 'up', since: ago(16) });
    await run(2);
    const after = await status();
    check(after);
    expect(after.gaps).toEqual([{ from: last, until: back }]);
    expect(siteOf(after, 'hello.vyoh.gg')).toMatchObject({
      since: back,
      outages: [
        { from, until: last },
        { from: back, until: null },
      ],
    });
  });

  test.for([2, 30])('because pulse was away for %i minutes', async (minutes, { expect }) => {
    await fail();
    const from = ago(4);
    const last = now().toISOString();
    await stop(minutes * MINUTE);
    const until = now().toISOString();
    const first = await status();
    check(first);
    // Nothing was checked since. After a short time that is not late yet.
    expect(first.gaps).toEqual([{ from: last, until: minutes < 3 ? until : null }]);
    expect(siteOf(first, 'hello.vyoh.gg')).toMatchObject({ state: 'unknown', since: last });

    await run(5);
    const after = await status();
    check(after);
    const { outages, since } = siteOf(after, 'hello.vyoh.gg');
    expect(outages).toEqual([
      { from, until: last },
      { from: since, until: null },
    ]);
    expect(since).toBe(ago(4));

    up('hello.vyoh.gg');
    await run(1);
    expect(await site()).toMatchObject({ state: 'up', since: ago(0) });
  });

  test('because its database was restored', async () => {
    await fail();
    const from = ago(4);
    await run(20);
    const dumpedAt = ago(10);
    wait(SECOND);
    await send(fact('deployer.vyoh-argus', 'gg.vyoh.restore', 'pulse', { data: { dumpedAt } }));
    const until = ago(0);
    up('hello.vyoh.gg');
    await run(1);

    const after = await status();
    check(after);
    expect(after.gaps).toEqual([{ from: dumpedAt, until }]);
    expect(siteOf(after, 'hello.vyoh.gg')).toMatchObject({
      state: 'up',
      since: ago(0),
      outages: [{ from, until: dumpedAt }],
    });
  });

  test('and a site that went down meanwhile is down from the first check after it', async () => {
    down(...everything().filter((address) => address !== 'pulse.vyoh.gg'));
    await run(5);
    // On the server of pulse, so pulse itself goes on judging it.
    down('pulse.vyoh.gg');
    await run(5);
    expect(siteOf(await world.sites(), 'pulse.vyoh.gg')).toMatchObject({
      state: 'unknown',
      outages: [],
    });
    up(...everything());
    down('hello.vyoh.gg');
    await run(1);
    up('hello.vyoh.gg');
    await run(1);

    // Two failed checks, a time away, and the third.
    down('hello.vyoh.gg');
    await run(2);
    await stop(2 * MINUTE);
    await run(1);
    const after = await status();
    check(after);
    const [last] = siteOf(after, 'hello.vyoh.gg').outages.slice(-1);
    expect(last).toEqual({ from: ago(0), until: null });
  });

  test('but not because a server is silent', async () => {
    world.out.reporting.delete('vyoh');
    await run(10);
    world.out.reporting.add('vyoh');
    await run(2);

    expect((await status()).gaps).toEqual([]);
  });
});

test('a short deploy of pulse does not show', async () => {
  down('hello.vyoh.gg');
  await run(5);
  const before = await status();
  await stop(50 * SECOND);

  const after = await status();
  expect(after).toEqual({ ...before, now: now().toISOString() });
  expect(after.checkedAt).toBe(before.checkedAt);
});

test('only `now` is new in two answers from the same memory', async () => {
  const first = await status();
  wait(10 * SECOND);
  const second = await status();

  expect(second).toEqual({ ...first, now: now().toISOString() });
  expect(second.now).not.toBe(first.now);
});

test('has at most 300 outages of a site, and says nothing about the time before those', async () => {
  const at = (hours: number) => new Date(now().getTime() - hours * HOUR);
  await db.update(sites).set({ firstCheckedAt: at(80 * 24) });
  const address = 'hello.vyoh.gg';
  const many = Array.from({ length: 310 }, (_, nth) => ({
    address,
    from: at(4 * (310 - nth)),
    until: at(4 * (310 - nth) - 1),
  }));
  await db.insert(outages).values(many);
  await round();

  const { outages: shown, watchedFrom } = await site();
  expect(shown).toHaveLength(300);
  expect(watchedFrom).toBe(shown[0]?.from);
  expect(shown[0]?.from).toBe(at(1_200).toISOString());
});

test('goes back 90 days', async () => {
  const address = 'hello.vyoh.gg';
  const before = (days: number) => new Date(now().getTime() - days * DAY);
  await db.update(sites).set({ firstCheckedAt: before(200), backAt: before(100) });
  await db.insert(outages).values({ address, from: before(101), until: before(100) });
  await round();

  const limit = before(90).toISOString();
  expect(await site()).toMatchObject({ since: limit, watchedFrom: limit, outages: [] });
});

test('the console sees every site by its own address, with its key', async () => {
  const { sites: all } = await world.sites();
  expect(all.map(({ name, address }) => [name, address]).sort()).toEqual(
    everything()
      .filter((address) => address !== 'network.example')
      .map((address) => [address, address])
      .sort(),
  );

  const get = (key: string | undefined) =>
    world.app.inject({
      method: 'GET',
      url: '/api/sites',
      headers: key ? { authorization: `Bearer ${key}` } : {},
    });
  expect((await get(undefined)).statusCode).toBe(401);
  expect((await get(world.keys.get('prometheus'))).statusCode).toBe(401);
  const { headers } = await get(world.keys.get('console'));
  expect(headers['cache-control']).toBe('no-store');
  expect(headers).not.toHaveProperty('access-control-allow-origin');
});

test('answers 503 until the first check', async () => {
  const app = buildApp({ logger: false, lists: world.lists });
  const response = await app.inject({ method: 'GET', url: '/api/status' });
  await app.close();

  expect(response.statusCode).toBe(503);
  expect(response.json()).toMatchObject({ statusCode: 503 });
});

test('a site elsewhere that is down is no problem, and only the state has it', async () => {
  down('network.example');
  await run(10);

  expect(await world.problems()).toEqual([]);
  expect(await world.signal('site', 'network.example')).toMatchObject({ state: 'failed' });
  for (const { sites } of [await status(), await world.sites()]) {
    expect(sites.map(({ name }) => name)).not.toContain('network.example');
  }
});

test('a server that is down is not a pulse that is cut off, while a site elsewhere answers', async () => {
  world.lists.sites = world.lists.sites.map((one) => ({ ...one, server: 'vyoh' }));
  const network = world.lists.sites.find(({ onlyShowsNetwork }) => onlyShowsNetwork);
  delete network?.server;
  world.out.reporting.delete('vyoh');
  down(...everything().filter((address) => !/network|pulse|console/.test(address)));
  await run(8);

  expect(await world.problems()).toEqual(['server-down vyoh']);
});

test('a site of the list that is left out is only for the console', async () => {
  world.lists.sites = [...world.lists.sites, { address: 'sign-in.example' }];
  world.lists.page = { ...world.lists.page, leaveOut: ['pulse', 'sign-in.example'] };
  down('sign-in.example');
  await run(4);

  expect((await status()).sites.map(({ name }) => name)).not.toContain('sign-in.example');
  expect(siteOf(await world.sites(), 'sign-in.example').state).toBe('down');
  expect(await world.problems()).toEqual(['failed sign-in.example']);
});
