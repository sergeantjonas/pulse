import { afterAll, beforeEach, expect, test } from 'vitest';
import { buildApp } from '../src/server/app.ts';
import { type NewFact, recordTogether } from '../src/server/record.ts';
import { OWN_SOURCE, SITE } from '../src/server/rules/fact.ts';
import { MINUTE } from '../src/server/rules/time.ts';
import { makeSimulation } from './simulation.ts';

const world = makeSimulation();
const { app, fact, send, keys, wait } = world;
afterAll(world.close);
beforeEach(world.reset);

const ask = (key: string | undefined, from = app) =>
  from.inject({ url: '/api/metrics', headers: { authorization: `Bearer ${key}` } });
const numbers = async () => {
  const { body } = await ask(keys.get('prometheus'));
  return body.split('\n').filter((line) => line !== '' && !line.startsWith('#'));
};

test('gives the numbers of the newest reports in the form of Prometheus', async () => {
  const containers = [
    { name: 'hello/app', memory: 61_000_000, memoryLimit: 268_435_456, cpuSeconds: 72.5 },
    { name: 'odd"\\/a/b\n', restarts: 3, labels: { server: 1 } },
  ];
  const disk = { free: 72e9, total: 80e9 };
  const memory = { available: 6e9, total: 8e9 };
  await send(
    fact('deployer.vyoh', 'gg.vyoh.server', 'vyoh', { data: { containers, disk, memory } }),
  );

  const response = await ask(keys.get('prometheus'));

  expect(response.headers['content-type']).toBe('text/plain; version=0.0.4; charset=utf-8');
  expect(response.body).toContain(
    `# HELP vyoh_server_disk_free_bytes Free room on the disk of a server.
# TYPE vyoh_server_disk_free_bytes gauge
vyoh_server_disk_free_bytes{server="vyoh"} 72000000000
# HELP`,
  );
  const hello = '{server="vyoh",project="hello",container="app"}';
  expect(await numbers()).toEqual([
    'vyoh_server_disk_free_bytes{server="vyoh"} 72000000000',
    'vyoh_server_disk_bytes{server="vyoh"} 80000000000',
    'vyoh_server_memory_available_bytes{server="vyoh"} 6000000000',
    'vyoh_server_memory_bytes{server="vyoh"} 8000000000',
    `vyoh_container_memory_bytes${hello} 61000000`,
    `vyoh_container_memory_limit_bytes${hello} 268435456`,
    `vyoh_container_cpu_seconds_total${hello} 72.5`,
    'vyoh_container_restarts_total{server="vyoh",project="odd\\"\\\\",container="a/b\\n"} 3',
  ]);
});

test('gives none of a server that is silent', async () => {
  const report = (server: string) =>
    send(
      fact(`deployer.${server}`, 'gg.vyoh.server', server, {
        data: { disk: { free: 1, total: 2 } },
      }),
    );
  await report('vyoh');
  await report('vyoh-argus');
  wait(4 * MINUTE);
  await report('vyoh-argus');
  expect(await numbers()).toHaveLength(4);

  wait(2 * MINUTE);

  expect(await numbers()).toEqual([
    'vyoh_server_disk_free_bytes{server="vyoh-argus"} 1',
    'vyoh_server_disk_bytes{server="vyoh-argus"} 2',
  ]);
});

test('gives how fast each site answers, and nothing for one that is down', async () => {
  const check = (subject: string, change: Partial<NewFact> = {}): NewFact => ({
    source: OWN_SOURCE,
    id: `${subject} ${world.now().toISOString()}`,
    type: SITE,
    subject,
    time: world.now(),
    nextBefore: new Date(world.now().getTime() + 3 * MINUTE),
    outcome: 'ok',
    text: null,
    data: { status: 200, answerMs: 123 },
    ...change,
  });
  const sites = [
    { address: 'fast.example' },
    { address: 'down.example' },
    { address: 'network.example', onlyShowsNetwork: true },
  ];
  const lists = { ...world.lists, sites };
  const other = buildApp({ logger: false, lists, now: world.now });
  const keep = (...checks: NewFact[]) =>
    recordTogether(world.db as never, lists, checks, world.now());
  const answers = async () =>
    (await ask(keys.get('prometheus'), other)).body
      .split('\n')
      .filter((line) => line.startsWith('vyoh_site'));

  await keep(check('fast.example'), check('down.example'), check('network.example'));
  expect(await answers()).toEqual([
    'vyoh_site_answer_seconds{address="down.example"} 0.123',
    'vyoh_site_answer_seconds{address="fast.example"} 0.123',
  ]);

  wait(MINUTE);
  const failed = { outcome: 'failed', text: 'it answered 500', data: { status: 500 } } as const;
  await keep(check('fast.example'), check('down.example', failed));
  expect(await answers()).toEqual(['vyoh_site_answer_seconds{address="fast.example"} 0.123']);

  // Without new checks, the last number is old.
  wait(4 * MINUTE);
  expect(await answers()).toEqual([]);
  await other.close();
});

test('gives none of a sender that left the list', async () => {
  const senders = world.lists.senders.filter(({ server }) => server !== 'vyoh');
  const lists = { ...world.lists, senders };
  const later = buildApp({ logger: false, lists, now: world.now });
  await send(
    fact('deployer.vyoh', 'gg.vyoh.server', 'vyoh', { data: { disk: { free: 1, total: 2 } } }),
  );

  const { body } = await ask(keys.get('prometheus'), later);
  await later.close();

  expect(await numbers()).toHaveLength(2);
  expect(body).toBe('');
});

test('each key opens one address', async () => {
  expect((await app.inject({ url: '/api/metrics' })).statusCode).toBe(401);
  expect((await ask(keys.get('console'))).statusCode).toBe(401);
  expect((await ask(keys.get('deployer.vyoh'))).statusCode).toBe(401);
  const headers = { authorization: `Bearer ${keys.get('prometheus')}` };
  expect((await app.inject({ url: '/api/state', headers })).statusCode).toBe(401);
});
