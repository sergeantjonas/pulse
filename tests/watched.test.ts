import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { buildApp } from '../src/server/app.ts';
import { MESSAGES } from '../src/server/messages/table.ts';
import { makePinger, readOutsideCheck } from '../src/server/outside-check.ts';
import { MINUTE } from '../src/server/rules/time.ts';
import { makeTelling } from './telling.ts';

const world = await makeTelling();
const { discord, fact, send, run, round, wait, now, db, lists, log, failed, good, setRows } = world;
const { shows, notified } = discord;

/** What the deployer on this server hears when it reports. */
async function hears(server = 'vyoh') {
  const { waiting } = await send(fact(`deployer.${server}`, 'gg.vyoh.server', server));
  return waiting && { ...waiting, since: new Date(waiting.since) };
}

/** A stand-in for healthchecks.io. */
let answer = { status: 200, text: 'OK' };
let pings = 0;
const outside = createServer((_request, response) => {
  pings += 1;
  response.writeHead(answer.status).end(answer.text);
});
await new Promise<void>((resolve) => outside.listen(0, '127.0.0.1', resolve));
const address = `http://127.0.0.1:${(outside.address() as AddressInfo).port}/the-check`;

beforeEach(async () => {
  answer = { status: 200, text: 'OK' };
  await world.reset();
  pings = 0;
});
afterAll(async () => {
  outside.close();
  await world.close();
});

describe('the deployer that watches pulse hears', () => {
  const unavailable = () => ({ status: 503 });

  test('since when messages wait, and which, until Discord took them', async () => {
    await failed('gg.vyoh.container', 'hello/app');
    await run(1);
    expect(await hears()).toBeNull();

    discord.fail(unavailable);
    await good('gg.vyoh.container', 'hello/app');
    await round();
    const since = now();
    await run(2);
    await failed('gg.vyoh.deploy', 'notes');
    await run(20);
    expect(await hears()).toEqual({
      since,
      count: 2,
      titles: [
        expect.stringMatching(
          /^Solved after \d min: Container hello\/app on vyoh does not stay up$/,
        ),
        'The deploy of notes failed',
      ],
    });
    // The titles say what is wrong, and the other one does nothing with them.
    expect(await hears('vyoh-argus')).toBeNull();

    discord.works();
    await run(2);
    expect(await hears()).toBeNull();
    // It starts again with the next one.
    await run(5);
    discord.fail(unavailable);
    await good('gg.vyoh.deploy', 'notes');
    await round();
    expect(await hears()).toMatchObject({ since: now(), count: 1 });
  });

  test('that Discord takes nothing, also when every problem is over in time', async () => {
    discord.fail(unavailable);
    await failed('gg.vyoh.deploy', 'notes');
    await round();
    const since = now();
    await run(8);
    await good('gg.vyoh.deploy', 'notes');
    await run(8);
    expect(await hears()).toMatchObject({ since, count: 1 });
    // It asks, and sends nothing any more.
    discord.works();
    await run(2);
    expect(await hears()).toBeNull();
    expect([discord.requests().at(-1), shows()]).toEqual(['GET', []]);
  });

  test('nothing of a change that Discord refuses, because it does answer', async () => {
    await failed('gg.vyoh.deploy', 'notes');
    await run(1);
    discord.fail(() => ({ status: 429, body: { code: 30046 } }));
    await good('gg.vyoh.deploy', 'notes');
    await run(40);
    const { since } = (await hears()) ?? {};
    expect(now().getTime() - (since?.getTime() ?? 0)).toBeLessThan(6 * MINUTE);

    // One that the owner never saw does count.
    await failed('gg.vyoh.deploy', 'hello');
    discord.fail(({ method }) => (method === 'POST' ? { status: 400, body: {} } : undefined));
    await run(20);
    const later = (await hears()) ?? { since: now(), titles: [] };
    expect(later.titles).toEqual(['The deploy of hello failed']);
    expect(now().getTime() - later.since.getTime()).toBeGreaterThan(15 * MINUTE);
  });

  test('of many only the first ten', async () => {
    discord.fail(unavailable);
    for (let count = 1; count <= 12; count += 1) {
      await failed('gg.vyoh.container', `hello/app-${count}`);
    }
    await round();
    expect(await hears()).toMatchObject({ count: 12, titles: { length: 10 } });
  });

  test('nothing about a message that waits for its hours', async () => {
    const row = MESSAGES['gg.vyoh.deploy failed'];
    setRows({ 'gg.vyoh.deploy failed': { ...row, hours: { from: 14, until: 21 } } });
    discord.fail(unavailable);
    await failed('gg.vyoh.deploy', 'hello');
    await run(59);
    expect(await hears()).toBeNull();
    await run(2);
    expect(await hears()).toMatchObject({ since: new Date('2027-01-10T13:00:00Z') });
  });
});

describe('the check outside', () => {
  let ping = makePinger(db as never, lists, address, log as never);
  beforeEach(() => {
    ping = makePinger(db as never, lists, address, log as never);
  });

  test('gets a ping only after a good round', async () => {
    await ping(now());
    expect(pings).toBe(1);
    wait(2 * MINUTE);
    await ping(now());
    expect(pings).toBe(1);
  });

  test('gets none while a message waits for 15 minutes, and then again', async () => {
    discord.fail(() => ({ status: 404, body: { code: 10015 } }));
    await failed('gg.vyoh.deploy', 'hello');
    await run(14);
    await ping(now());
    expect(pings).toBe(1);
    await run(2);
    await ping(now());
    expect(pings).toBe(1);

    discord.works();
    await run(6);
    await ping(now());
    expect(pings).toBe(2);
  });

  test('that does not know its address any more is one problem after an hour', async () => {
    await ping(now());
    answer = { status: 200, text: 'OK (not found)' };
    await ping(now());
    await run(59);
    await ping(now());
    await run(1);
    expect(notified()).toEqual([]);
    await ping(now());
    await run(1);
    const title = 'pulse cannot use healthchecks.io';
    expect(notified()).toEqual([title]);
    expect(shows()).toEqual([
      expect.stringContaining('\nReason: it answered 200 OK (not found)\n'),
    ]);

    // The deployer pings the same one.
    const subject = 'healthchecks.io';
    await failed('gg.vyoh.way-out', subject, 'it answered 200 OK (not found)');
    await run(5);
    expect(notified()).toHaveLength(1);
    answer = { status: 200, text: 'OK' };
    // A new pulse, which only knows what is in its database.
    ping = makePinger(db as never, lists, address, log as never);
    await ping(now());
    await run(9);
    expect(shows()).toEqual([expect.stringMatching(/^Solved after \d+ min: pulse cannot/)]);
    // That one has a wrong address of its own, or it would have heard by now.
    await run(3);
    expect(notified()).toEqual([title, 'deployer.vyoh cannot use healthchecks.io']);
    await good('gg.vyoh.way-out', subject);
    await run(1);
    expect(shows()[1]).toMatch(/^Solved after \d min: deployer\.vyoh cannot/);
  });

  test('that the deployer cannot use is one problem, also when pulse cannot either', async () => {
    await failed('gg.vyoh.way-out', 'healthchecks.io', 'it gave no answer');
    await run(1);
    answer = { status: 500, text: '' };
    // Nothing new is known of the first one while its server is silent.
    world.out.reporting.delete('vyoh');
    await ping(now());
    await run(61);
    await ping(now());
    await run(1);
    expect(notified()).toEqual([
      'deployer.vyoh cannot use healthchecks.io',
      'The deployer of vyoh is silent',
    ]);
  });
});

describe('pulse itself', () => {
  afterEach(() => vi.unstubAllEnvs());

  test.each([
    ['', 1],
    ['DEPLOY_CHECK', 0],
    ['EXAMPLE_SECRETS', 0],
  ])('pings when it starts, and not with %s', async (name, count) => {
    // `pnpm verify` runs the tests with the examples.
    vi.stubEnv('EXAMPLE_SECRETS', '');
    if (name) vi.stubEnv(name, 'true');
    const app = buildApp({ logger: false, lists, now, outsideCheck: address });
    await app.ready();
    await vi.waitFor(() => expect(pings).toBe(1), { timeout: 500 }).catch(() => {});
    await app.close();
    expect(pings).toBe(count);
  });

  test('does not start with a wrong address, and does not show it', () => {
    const OUTSIDE_CHECK = 'https://hc-ping.com/01234567-89ab-cdef-0123-456789abcdef';
    expect(readOutsideCheck({ OUTSIDE_CHECK: `${OUTSIDE_CHECK}\n` })).toBe(OUTSIDE_CHECK);
    expect(() => readOutsideCheck({ OUTSIDE_CHECK: `${OUTSIDE_CHECK}/fail` })).toThrow(
      /^OUTSIDE_CHECK is not the ping address of a check at healthchecks\.io\.$/,
    );
  });
});
