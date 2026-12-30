import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { buildApp } from '../src/server/app.ts';
import { messages } from '../src/server/db/schema.ts';
import { readDiscord } from '../src/server/messages/discord.ts';
import { DAY, HOUR, SECOND } from '../src/server/rules/time.ts';
import { OWNER } from './discord.ts';
import { DEPLOYER, makeTelling } from './telling.ts';

const world = await makeTelling();
const { discord, channel, log, run, pass, round, wait, state, now, lists, db, failed, good, told } =
  world;
const { shows, notified, requests } = discord;
beforeEach(world.reset);
afterAll(world.close);

describe('while Discord is away', () => {
  const unavailable = () => ({ status: 503 });

  test('nothing is lost, and what was over before that is only in the state', async () => {
    await failed('gg.vyoh.container', 'hello/app');
    await round();
    discord.fail(unavailable);
    await good('gg.vyoh.container', 'hello/app');
    await failed('gg.vyoh.deploy', 'hello');
    await failed('gg.vyoh.deploy', 'notes');
    await run(30);
    await good('gg.vyoh.deploy', 'notes');
    // Also when pulse starts again meanwhile.
    world.restart();
    await run(30);
    expect(notified()).toEqual(['Container hello/app on vyoh stopped']);
    expect(await told()).toEqual(['waiting']);

    discord.works();
    await run(2);
    expect(shows()).toEqual([
      'Container hello/app on vyoh runs again, after 1 min',
      `The deploy of hello failed\nReason: it did not start\n${DEPLOYER}`,
    ]);
    expect((await state()).missed).toMatchObject([{ kind: 'failed', subject: 'notes' }]);

    await pass(8 * DAY);
    expect((await state()).missed).toEqual([]);
  });

  test.each([
    ['does not answer', () => 'hangs' as const, 'TimeoutError'],
    [
      'knows no such webhook',
      () => ({ status: 404, body: { code: 10015 } }),
      'status 404, code 10015',
    ],
    [
      'answers in a way that is not its own',
      () => ({ status: 200, body: {} }),
      'no id in the answer',
    ],
  ])('because it %s, pulse tries it less often', async (_name, trouble, reason) => {
    discord.fail(trouble);
    await failed('gg.vyoh.deploy', 'hello');
    await failed('gg.vyoh.deploy', 'notes');
    await run(10);

    // One at a time, because the next one would fail as well.
    expect(requests().length).toBeLessThan(15);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ reason }), 'Discord is away');
    discord.works();
    await run(6);
    expect(shows()).toHaveLength(2);
  });

  test('because too much was sent, it waits as long as Discord asks', async () => {
    discord.fail(() => ({ status: 429, body: { retry_after: 299.5, global: false } }));
    await failed('gg.vyoh.deploy', 'hello');
    await round();
    discord.works();
    await run(4);
    expect(requests()).toEqual(['POST']);
    await run(1);
    expect(shows()).toHaveLength(1);
  });

  test('nothing of its address is in the log', async () => {
    discord.fail(() => 'hangs');
    await failed('gg.vyoh.deploy', 'hello');
    await run(2);
    discord.fail(() => ({ status: 400, body: { code: 50035, message: 'secret-token' } }));
    await run(2);
    discord.works();
    await run(8);

    expect(log.error).toHaveBeenCalled();
    const lines = JSON.stringify([log.info, log.warn, log.error].map(({ mock }) => mock.calls));
    expect(lines).not.toMatch(/secret-token|webhooks/);
  });
});

test.each([{ code: 50035 }, {}])(
  'a message that Discord refuses with %j holds up no other one',
  async (body) => {
    discord.fail(({ content }) =>
      content.includes('of hello') ? { status: 400, body } : undefined,
    );
    await failed('gg.vyoh.deploy', 'hello');
    await failed('gg.vyoh.deploy', 'notes');
    await run(3);
    expect(notified()).toEqual(['The deploy of notes failed']);
    expect(requests()).toEqual(['POST', 'POST']);
    expect(await told()).toEqual(['waiting', 'sent']);

    discord.works();
    await run(6);
    expect(notified()).toHaveLength(2);
  },
);

test.each([
  ['may not change it', { status: 403, body: { code: 50005 } }],
  ['has changed it too often', { status: 429, body: { code: 30046 } }],
])('a change that Discord refuses because pulse %s holds up no other one', async (_why, answer) => {
  await failed('gg.vyoh.deploy', 'hello');
  await failed('gg.vyoh.deploy', 'notes');
  await run(1);
  discord.fail(({ content }) => (content.includes('of hello') ? answer : undefined));
  await good('gg.vyoh.deploy', 'hello');
  await good('gg.vyoh.deploy', 'notes');
  await run(2);

  expect(shows()).toEqual([
    expect.stringMatching(/^The deploy of hello failed/),
    expect.stringMatching(/^The deploy of notes works again, after /),
  ]);
});

test('a message that leaves on another day has the date of its times', async () => {
  discord.fail(() => ({ status: 503 }));
  world.out.failing.add('hello.vyoh.gg');
  await run(4);
  expect(await db.select({ text: messages.text }).from(messages)).toEqual([
    { text: expect.stringContaining('\nSince 13:01.') },
  ]);
  await pass(12 * HOUR);
  discord.works();
  await run(2);

  expect(shows()).toEqual([expect.stringContaining('\nSince 10 Jan 13:01.')]);
});

test('a server that stops tells no more after what it was doing', async () => {
  await failed('gg.vyoh.deploy', 'hello');
  await failed('gg.vyoh.deploy', 'notes');
  world.stopTelling();
  await round();
  const stop = new AbortController();
  const stopping = {
    ...channel,
    post: (text: string, hasMention: boolean) => {
      stop.abort();
      return channel.post(text, hasMention);
    },
  };
  await world.startTeller(stopping)(now(), stop.signal);
  expect(shows()).toHaveLength(1);
  await world.tell();

  expect(shows()).toHaveLength(2);
});

test('a message that was removed by hand comes back only for something that is open', async () => {
  await failed('gg.vyoh.deploy', 'hello');
  await failed('gg.vyoh.deploy', 'notes');
  await run(1);
  discord.clear();
  await failed('gg.vyoh.deploy', 'hello', 'the migration failed');
  await good('gg.vyoh.deploy', 'notes');
  await run(2);

  expect(shows()).toEqual([expect.stringContaining('the migration failed')]);
  expect(await told()).toEqual(['sent']);
});

test('a problem that ends while its message is on its way is still solved', async () => {
  await failed('gg.vyoh.deploy', 'hello');
  world.stopTelling();
  await round();
  const slow = {
    ...channel,
    post: async (text: string, hasMention: boolean) => {
      const answer = await channel.post(text, hasMention);
      await good('gg.vyoh.deploy', 'hello');
      wait(15 * SECOND);
      await round();
      return answer;
    },
  };
  await world.startTeller(slow)(now());
  await world.tell();

  expect(shows()).toEqual(['The deploy of hello works again, after 1 min']);
  expect((await state()).missed).toEqual([]);
});

describe('while pulse is cut off', () => {
  const ELSEWHERE = ['hello.vyoh.gg', 'notes.vyoh.gg', 'plex.example', 'requests.example'];

  test('only that is sent, and the rest after the next good round', async () => {
    await failed('gg.vyoh.deploy', 'hello');
    discord.fail(() => ({ status: 503 }));
    await round();
    for (const site of [...ELSEWHERE, 'elsewhere.example']) world.out.failing.add(site);
    await run(6);
    // Discord is there after all, so the owner can hear of it.
    discord.works();
    await run(2);
    expect(notified()).toEqual(['Pulse reaches nothing outside vyoh-argus']);

    world.out.failing.clear();
    await run(2);
    expect(notified()).toHaveLength(2);
    expect(shows()).toEqual(
      [
        expect.stringContaining('The deploy of hello failed'),
        expect.stringMatching(
          /^Pulse reaches the network outside vyoh-argus again, after \d+ min$/,
        ),
      ].reverse(),
    );
  });
});

test('nothing is told from before pulse was away', async () => {
  world.stopTelling();
  await failed('gg.vyoh.deploy', 'hello');
  await round();
  wait(HOUR);
  await world.tell();
  expect(requests()).toEqual([]);
});

test('one message tells since when pulse was away', async () => {
  await world.stop(3 * HOUR);
  await run(20);

  expect(notified()).toEqual(['Pulse was away']);
});

describe('pulse itself', () => {
  afterEach(() => vi.unstubAllEnvs());

  async function startAndStop(isDone: () => boolean) {
    const app = buildApp({
      logger: false,
      lists,
      now,
      discord: { address: discord.address, owner: OWNER },
    });
    await app.ready();
    // Far longer than the first message needs.
    await vi.waitFor(() => expect(isDone()).toBe(true), { timeout: 500 }).catch(() => {});
    await app.close();
  }

  beforeEach(async () => {
    // `pnpm verify` runs the tests with the examples.
    vi.stubEnv('EXAMPLE_SECRETS', '');
    world.stopTelling();
    await failed('gg.vyoh.deploy', 'hello');
    await round();
  });

  test('sends what waits when it starts', async () => {
    await startAndStop(() => notified().length > 0);
    expect(notified()).toEqual(['The deploy of hello failed']);
  });

  test.each(['DEPLOY_CHECK', 'EXAMPLE_SECRETS'])('sends nothing with %s', async (name) => {
    vi.stubEnv(name, 'true');
    await startAndStop(() => requests().length > 0);
    expect(requests()).toEqual([]);
  });

  test('does not start with a wrong address or owner, and does not show them', () => {
    const DISCORD_MUST_ACT = 'https://discord.com/api/webhooks/1/token_-9';
    expect(readDiscord({ DISCORD_MUST_ACT, DISCORD_OWNER: `${OWNER}\n` })).toEqual({
      address: 'https://discord.com/api/v10/webhooks/1/token_-9',
      owner: OWNER,
    });
    const wrong = { DISCORD_MUST_ACT: 'https://evil.example/api/webhooks/1/token' };
    expect(() => readDiscord({ ...wrong, DISCORD_OWNER: OWNER })).toThrow(
      /^DISCORD_MUST_ACT is not the address of a webhook at Discord\.$/,
    );
    expect(() => readDiscord({ DISCORD_MUST_ACT, DISCORD_OWNER: '@jonas' })).toThrow(
      /^DISCORD_OWNER is not the id of a user\.$/,
    );
  });
});
