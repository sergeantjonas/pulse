import { afterAll, beforeEach, expect, test } from 'vitest';
import { makeCollectorWatch } from '../src/server/numbers/collectors.ts';
import type { Ask } from '../src/server/numbers/prometheus.ts';
import { HOUR, MINUTE } from '../src/server/rules/time.ts';
import { makeTelling } from './telling.ts';

const world = await makeTelling();
const { db, lists, now, run, problems, history, failed, good } = world;
const { shows, notified } = world.discord;

/** The servers whose collector sends, and when it last did. */
let sending: Set<string>;
let newest: Map<string, number>;
let isAway: boolean;
const ask: Ask = async () => {
  if (isAway) throw new Error('it answered 502');
  return [...newest].map(([server, at]) => ({ labels: { server }, values: [at / 1000] }));
};
let look: ReturnType<typeof makeCollectorWatch>;
const start = () => {
  look = makeCollectorWatch(db as never, lists, ask);
};

/** Pulse runs, and looks every 5 minutes. */
async function pass(minutes: number) {
  for (let at = 0; at < minutes; at += 5) {
    await run(5);
    for (const server of sending) newest.set(server, now().getTime() - 20_000);
    if (isAway) await expect(look(now())).rejects.toThrow('502');
    else await look(now());
    await world.round();
  }
}

beforeEach(async () => {
  await world.reset();
  sending = new Set(['vyoh', 'vyoh-argus']);
  newest = new Map();
  isAway = false;
  start();
  await pass(20);
});
afterAll(world.close);

const TITLE = 'The collector of vyoh sends nothing';

test('tells once that a collector sends nothing, and that it does again', async () => {
  expect(await problems()).toEqual([]);
  sending.delete('vyoh');
  await pass(10);
  expect(await problems()).toEqual([]);
  await pass(5);
  expect(await problems()).toEqual(['failed vyoh']);
  await pass(45);

  expect(await problems()).toEqual(['failed vyoh']);
  expect(shows()).toEqual([
    `${TITLE}
Reason: its newest number is of 10 Jan 13:19
The graphs of vyoh stand still, and its logs may be missing too.
First: \`docker logs --tail 50 platform_collector-collector-1\` on vyoh`,
  ]);
  expect(notified()).toEqual([TITLE]);

  sending.add('vyoh');
  await pass(5);
  expect(await history()).toEqual(['failed vyoh (solved)']);
  expect(shows()).toEqual([
    expect.stringMatching(/^The collector of vyoh sends its numbers again, after \d+ min$/),
  ]);
});

test('says it by day only', async () => {
  world.setNow(new Date('2027-01-10T21:00:00Z'));
  await run(5);
  sending.delete('vyoh');
  await pass(40);
  expect(await problems()).toContain('failed vyoh');
  expect(notified()).not.toContain(TITLE);
});

test('says nothing new while the server is silent, and gives it time when it is back', async () => {
  sending.delete('vyoh');
  world.out.reporting.delete('vyoh');
  await pass(60);
  expect(await problems()).not.toContain('failed vyoh');

  world.out.reporting.add('vyoh');
  await pass(10);
  expect(await problems()).not.toContain('failed vyoh');
  await pass(10);
  expect(await problems()).toContain('failed vyoh');
});

test('says nothing while Prometheus is away, and gives what waited time to come in', async () => {
  isAway = true;
  sending.clear();
  await pass(60);
  expect(await problems()).toEqual([]);

  isAway = false;
  await pass(10);
  expect(await problems()).toEqual([]);
  sending = new Set(['vyoh', 'vyoh-argus']);
  await pass(30);
  expect(await history()).toEqual([]);
});

test('leaves one whose container stopped to the deployer', async () => {
  world.out.containers.vyoh?.push('platform_collector/collector');
  sending.delete('vyoh');
  await failed('gg.vyoh.container', 'platform_collector/collector');
  await pass(60);
  expect(await problems()).toEqual(['failed platform_collector/collector']);

  await good('gg.vyoh.container', 'platform_collector/collector');
  await pass(25);
  expect(await problems()).toEqual(['failed vyoh']);
});

test('tells of one that never sent anything, also after pulse started again', async () => {
  newest.clear();
  sending.delete('vyoh');
  start();
  await pass(25);
  expect(shows()[0]).toContain('Reason: it sent no number in the last 24 hours');
  start();
  await pass(HOUR / MINUTE);
  expect(await history()).toEqual(['failed vyoh']);
});

test('closes when the numbers are back, also while the deployer is silent', async () => {
  sending.delete('vyoh');
  await pass(20);
  world.out.reporting.delete('vyoh');
  await pass(10);
  expect(await problems()).toContain('failed vyoh');
  sending.add('vyoh');
  await pass(5);
  expect(await history()).toContain('failed vyoh (solved)');
});

test('drops the problem of a server that left the list', async () => {
  sending.delete('vyoh');
  await pass(20);
  const { senders } = lists;
  lists.senders = senders.filter(({ server }) => server !== 'vyoh');
  world.out.reporting.delete('vyoh');
  await pass(10);
  lists.senders = senders;
  expect(await history()).toContain('failed vyoh (gone)');
});

test('says it again after pulse was restored', async () => {
  sending.delete('vyoh');
  await pass(20);
  const { id } = (await world.signal('collector', 'vyoh')).fact ?? {};
  world.wait(MINUTE);
  await world.send(world.fact('deployer.vyoh-argus', 'gg.vyoh.restore', 'pulse'));
  await world.round();
  await pass(5);
  const again = await world.signal('collector', 'vyoh');
  expect(again.state).toBe('failed');
  expect(again.fact?.id).not.toBe(id);
  // Beside the message about the restore itself.
  expect(notified().filter((title) => title === TITLE)).toHaveLength(1);
});
