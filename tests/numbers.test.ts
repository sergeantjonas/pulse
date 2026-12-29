import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  containerNumbersSchema,
  numbersNowSchema,
  projectNumbersSchema,
  serverNumbersSchema,
  siteNumbersSchema,
} from '../src/contract/numbers.ts';
import { buildApp } from '../src/server/app.ts';
import { readNewest } from '../src/server/numbers/collectors.ts';
import { openPrometheus } from '../src/server/numbers/prometheus.ts';
import { recordTogether } from '../src/server/record.ts';
import { OWN_SOURCE, SITE } from '../src/server/rules/fact.ts';
import { DAY, HOUR, MINUTE, SECOND } from '../src/server/rules/time.ts';
import { type Measured, startPrometheus } from './prometheus.ts';
import { makeWorld } from './world.ts';

const KEY = 'a'.repeat(64);
const SITES = ['fast.example', 'down.example', 'new.example'].map((address) => ({ address }));
const world = makeWorld({ sites: SITES });
const { db, keys, lists } = world;
// In the middle of a step, so the last complete one ended at 12:00.
world.setNow(new Date('2027-01-10T12:03:20Z'));
const NOON = Date.parse('2027-01-10T12:00:00Z');
const START = NOON - DAY;

/** One number a minute, at 10 seconds past, from one moment up to another. */
function measure(
  name: string,
  labels: Record<string, string>,
  valueAt: (at: number, minute: number) => number | null,
  from = START - 10 * MINUTE,
  until = world.now().getTime(),
): Measured {
  const numbers: Measured['numbers'] = [];
  for (let minute = 0; from + minute * MINUTE + 10 * SECOND <= until; minute += 1) {
    const at = from + minute * MINUTE + 10 * SECOND;
    const value = valueAt(at, minute);
    if (value !== null) numbers.push([at, value]);
  }
  return { name, labels, numbers };
}
/** A counter that grows by so much in each second of a minute. */
function count(rateAt: (at: number) => number | null) {
  let total = 0;
  return (at: number) => {
    const rate = rateAt(at);
    total += (rate ?? 0) * 60;
    return rate === null ? null : total;
  };
}

const vyoh = { job: 'server', server: 'vyoh' };
const argus = { job: 'server', server: 'vyoh-argus' };
const hour = (hours: number, minutes = 0) => START + hours * HOUR + minutes * MINUTE;
/** Nothing of `vyoh` was measured from 6:00 to 6:30 after the start. */
const unlessGap = (at: number, value: number) => (at >= hour(6) && at < hour(6, 30) ? null : value);
/** One minute of hard work, 8 hours after the start. */
const isBusy = (at: number) => at >= hour(8, 5) && at < hour(8, 6);
const container = (project: string, name: string) => ({
  job: 'pulse',
  server: 'vyoh',
  project,
  container: name,
});
const MONTH_AGO = NOON - 20 * DAY;

const MEASURED: Measured[] = [
  ...['0', '1'].map((cpu) =>
    measure(
      'node_cpu_seconds_total',
      { ...vyoh, cpu, mode: 'idle' },
      count((at) => unlessGap(at, isBusy(at) ? 0.2 : 0.9)),
    ),
  ),
  measure('node_memory_MemTotal_bytes', vyoh, (at) => unlessGap(at, 8e9)),
  measure('node_memory_MemAvailable_bytes', vyoh, (at) =>
    unlessGap(at, isBusy(at) ? 1e9 : 5_123_456_789),
  ),
  measure(
    'node_network_receive_bytes_total',
    { ...vyoh, device: 'eth0' },
    count(() => 1000),
  ),
  measure(
    'node_network_transmit_bytes_total',
    { ...vyoh, device: 'eth0' },
    count(() => 2000),
  ),
  measure('vyoh_server_disk_bytes', { job: 'pulse', server: 'vyoh' }, () => 250e9),
  measure('vyoh_server_disk_free_bytes', { job: 'pulse', server: 'vyoh' }, () => 123_456_789_012),
  // An hour of long ago, then nothing until today, and silent since 6 minutes.
  measure('node_memory_MemAvailable_bytes', argus, () => 6e9, MONTH_AGO, MONTH_AGO + HOUR),
  measure(
    'node_memory_MemAvailable_bytes',
    { ...argus, server: 'stopped' },
    () => 6e9,
    hour(20),
    hour(21),
  ),
  measure(
    'node_cpu_seconds_total',
    { ...argus, cpu: '0', mode: 'idle' },
    count(() => 1),
    START,
    world.now().getTime() - 6 * MINUTE,
  ),
  ...['app', 'database'].flatMap((name) => [
    measure('vyoh_container_memory_bytes', container('hello', name), () => 100e6),
    measure('vyoh_container_memory_limit_bytes', container('hello', name), () => 512e6),
    measure(
      'vyoh_container_cpu_seconds_total',
      container('hello', name),
      count(() => 0.1),
    ),
  ]),
  measure('vyoh_container_memory_bytes', container('hello_check', 'app'), () => 100e6),
  measure(
    'vyoh_container_cpu_seconds_total',
    container('hello_check', 'app'),
    count(() => 0.1),
  ),
  // Started again after 10 hours, and one report of 12:00 came a minute late.
  measure('vyoh_container_cpu_seconds_total', container('uneven', 'app'), (at) => {
    const minute = Math.floor((at - START) / MINUTE) + 10;
    const known = minute === 12 * 60 + 10 ? minute - 1 : minute;
    return (known >= 610 ? known - 610 : known) * 12;
  }),
  measure('vyoh_container_memory_bytes', container('platform_deployer', 'app"'), () => 1e6),
  measure(
    'vyoh_container_memory_bytes',
    container('gone', 'app'),
    () => 50e6,
    NOON - 3 * DAY,
    NOON - 3 * DAY + 115 * MINUTE,
  ),
  measure('vyoh_site_answer_seconds', { job: 'pulse', address: 'fast.example' }, () => 0.12345),
  // Down since 11:40.
  measure(
    'vyoh_site_answer_seconds',
    { job: 'pulse', address: 'down.example' },
    () => 0.2,
    START - 10 * MINUTE,
    NOON - 20 * MINUTE,
  ),
];

let prometheus: Awaited<ReturnType<typeof startPrometheus>>;
let app: ReturnType<typeof buildApp>;
const build = (numbers?: { address: string; key: string }) =>
  buildApp({ logger: false, lists, now: world.now, ...(numbers && { numbers }) });

beforeAll(async () => {
  prometheus = await startPrometheus(MEASURED);
  app = build({ address: prometheus.address, key: KEY });
  await world.send(
    world.fact('deployer.vyoh', 'gg.vyoh.server', 'vyoh', {
      data: {
        projects: ['hello', 'quiet'].map((name) => ({
          name,
          address: `${name}.example`,
          live: null,
        })),
        containers: [{ name: 'hello/app' }, { name: 'platform_deployer/app"' }],
      },
    }),
  );
  const time = world.now();
  const nextBefore = new Date(time.getTime() + 3 * MINUTE);
  const checks = SITES.map(({ address }) => ({
    ...{ source: OWN_SOURCE, type: SITE, id: address, subject: address, time, nextBefore },
    ...{ outcome: 'ok' as const, text: null, data: { status: 200 } },
  }));
  await recordTogether(db as never, lists, checks, time);
}, 60_000);
afterAll(async () => {
  prometheus?.stop();
  await Promise.all([app?.close(), world.close()]);
});

const ask = (path: string, key = keys.get('console'), from = app) =>
  from.inject({ url: `/api/numbers/${path}`, headers: { authorization: `Bearer ${key}` } });
async function read(path: string) {
  const response = await ask(path);
  expect(response.body).not.toBe('');
  expect(response.statusCode).toBe(200);
  expect(response.headers['cache-control']).toBe('no-store');
  return response.json();
}
const servers = async (period: string) =>
  serverNumbersSchema.parse(await read(`servers?period=${period}`));
const projects = async (period: string) =>
  projectNumbersSchema.parse(await read(`projects?period=${period}`));
const sites = async (period: string) =>
  siteNumbersSchema.parse(await read(`sites?period=${period}`));

test.each([
  ['day', '2027-01-09T12:00:00.000Z', 600, 144],
  ['week', '2027-01-03T12:00:00.000Z', 3600, 168],
  ['month', '2026-12-11T12:00:00.000Z', 7200, 360],
])('gives a %s in whole steps, up to the last complete one', async (period, from, step, count) => {
  const answers = [await servers(period), await projects(period), await sites(period)];
  for (const { from: first, stepSeconds, ...rows } of answers) {
    expect([first, stepSeconds]).toEqual([from, step]);
    const lists = Object.values(rows)
      .flat()
      .flatMap((row) => Object.values(row).filter(Array.isArray));
    expect(lists.length).toBeGreaterThan(0);
    for (const list of lists) expect(list).toHaveLength(count);
  }
});

test('gives the numbers of a server, rounded, with the highest minute', async () => {
  const [vyoh] = (await servers('day')).servers;
  expect(vyoh).toMatchObject({ name: 'vyoh', cores: 2, memoryBytes: 8e9, diskBytes: 250e9 });
  const at = (minutes: number) => minutes / 10;
  const quiet = at(60);
  expect(vyoh?.processor[quiet]).toBe(0.1);
  expect(vyoh?.memoryUsedBytes[quiet]).toBe(2_880_000_000);
  expect(vyoh?.diskUsedBytes[quiet]).toBe(126_500_000_000);
  expect(vyoh?.receivedBytesPerSecond[quiet]).toBe(1000);
  expect(vyoh?.sentBytesPerSecondHighest[quiet]).toBe(2000);
  const busy = at(8 * 60);
  expect(vyoh?.processor[busy]).toBeCloseTo(0.17, 2);
  expect(vyoh?.processorHighest[busy]).toBeCloseTo(0.8, 2);
  expect(vyoh?.memoryUsedBytesHighest[busy]).toBe(7e9);
});

test('leaves a gap where nothing was measured, and does not count it as rest', async () => {
  const [day] = (await servers('day')).servers;
  const around = (list: (number | null)[] | undefined) => list?.slice(35, 40);
  expect(around(day?.processor)).toEqual([0.1, null, null, null, 0.1]);
  expect(around(day?.processorHighest)).toEqual([0.1, null, null, null, 0.1]);
  const used = 2_880_000_000;
  expect(around(day?.memoryUsedBytes)).toEqual([used, null, null, null, used]);
  // Pulse went on, so the disk has no gap.
  expect(around(day?.diskUsedBytes)).not.toContain(null);

  // Half of this hour was measured. That half is its average.
  const [week] = (await servers('week')).servers;
  expect(week?.processor.at(6 - 24)).toBe(0.1);
  expect(week?.receivedBytesPerSecond.at(6 - 24)).toBe(1000);
});

test('says since when there are numbers, the same for each period', async () => {
  for (const period of ['day', 'week', 'month']) {
    expect((await servers(period)).servers.map(({ since }) => since)).toEqual([
      '2027-01-09T11:50:10.000Z',
      new Date(MONTH_AGO + 10 * SECOND).toISOString(),
    ]);
    expect((await sites(period)).sites.map(({ since }) => since)).toEqual([
      '2027-01-09T11:50:10.000Z',
      '2027-01-09T11:50:10.000Z',
      null,
    ]);
  }
});

test('adds up a project, and leaves out the check of a new version', async () => {
  const day = (await projects('day')).projects;
  expect(day.map(({ name, server, onList }) => [name, server, onList])).toEqual([
    ['hello', 'vyoh', true],
    ['platform_deployer', 'vyoh', false],
    ['quiet', 'vyoh', true],
    ['uneven', 'vyoh', false],
  ]);
  const [hello, , quiet] = day;
  expect(hello?.memoryUsedBytes[60]).toBe(200e6);
  // A fifth of a core, of two.
  expect(hello?.processor[60]).toBe(0.1);
  expect(hello?.processorHighest[60]).toBe(0.1);
  expect(quiet?.since).toBeNull();
  expect(new Set(quiet?.memoryUsedBytes)).toEqual(new Set([null]));
});

test('does not take a new start or a late report for hard work', async () => {
  const uneven = (await projects('day')).projects.find(({ name }) => name === 'uneven');
  const highest = uneven?.processorHighest.filter((value) => value !== null) ?? [];
  expect(highest).toHaveLength(144);
  expect(Math.max(...highest)).toBeLessThan(0.13);
  expect(Math.min(...highest)).toBeGreaterThan(0.07);
});

test('keeps a project that is gone as long as the period has numbers of it', async () => {
  const gone = (await projects('week')).projects.find(({ name }) => name === 'gone');
  expect(gone).toMatchObject({ onList: false, since: '2027-01-07T12:00:10.000Z' });
  expect(gone?.memoryUsedBytes.filter((value) => value !== null)).toEqual([50e6, 50e6]);
});

test('gives the answer times of every site, and none while it is down', async () => {
  const [down, fast, fresh] = (await sites('day')).sites;
  expect(fast?.answerMs.at(-1)).toBe(123);
  expect(down?.answerMs.slice(-4)).toEqual([200, 200, null, null]);
  expect(fresh?.address).toBe('new.example');
  expect(new Set(fresh?.answerMs)).toEqual(new Set([null]));
});

test('gives what is newest, and nothing that is too old', async () => {
  const { servers, projects, sites } = numbersNowSchema.parse(await read('now'));
  const at = '2027-01-10T12:03:10.000Z';
  expect(servers).toEqual([
    { name: 'vyoh', at, processor: 0.1, receivedBytesPerSecond: 1000, sentBytesPerSecond: 2000 },
    {
      ...{ name: 'vyoh-argus', at: null, processor: null },
      ...{ receivedBytesPerSecond: null, sentBytesPerSecond: null },
    },
  ]);
  expect(projects).toEqual([
    { name: 'hello', server: 'vyoh', at, processor: 0.1 },
    { name: 'quiet', server: 'vyoh', at: null, processor: null },
    { name: 'uneven', server: 'vyoh', at, processor: 0.1 },
  ]);
  expect(sites).toEqual([
    { address: 'down.example', at: null, answerMs: null },
    { address: 'fast.example', at, answerMs: 123 },
    { address: 'new.example', at: null, answerMs: null },
  ]);
});

test('knows when each collector sent its last number', async () => {
  const newest = await readNewest(
    openPrometheus({ address: prometheus.address, key: KEY }),
    world.now(),
  );
  // It looks at whole minutes, so the one of 12:03:10 comes with the next.
  expect([...newest].sort()).toEqual([
    ['stopped', new Date('2027-01-10T08:59:10Z')],
    ['vyoh', new Date('2027-01-10T12:02:10Z')],
  ]);
});

test('gives the memory of one container that the newest report names', async () => {
  const of = (name: string, server = 'vyoh') =>
    `container?server=${server}&name=${encodeURIComponent(name)}`;
  const hello = containerNumbersSchema.parse(await read(of('hello/app')));
  expect(hello).toMatchObject({ from: '2027-01-09T12:00:00.000Z', memoryLimitBytes: 512e6 });
  expect(hello.memoryUsedBytes).toEqual(new Array(144).fill(100e6));
  expect(hello.memoryUsedBytesHighest).toHaveLength(144);
  // A name with a quote stays a name.
  const odd = containerNumbersSchema.parse(await read(of('platform_deployer/app"')));
  expect(odd).toMatchObject({ memoryLimitBytes: null });
  expect(odd.memoryUsedBytes.at(-1)).toBe(1e6);

  expect((await ask(of('hello/database'))).statusCode).toBe(404);
  expect((await ask(of('hello/app', 'vyoh-argus'))).statusCode).toBe(404);
});

/** In the place of Prometheus, with an answer of our choice. */
async function standIn(listener: RequestListener) {
  const server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const other = build({ address: `http://127.0.0.1:${port}`, key: KEY });
  return {
    other,
    port,
    close: async () => {
      await other.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
const NOTHING = '{"status":"success","data":{"result":[]}}';

test('asks two things at a time, and only once for who comes together', async () => {
  let [open, most, count] = [0, 0, 0];
  const { other, close } = await standIn((_request, response) => {
    count += 1;
    open += 1;
    most = Math.max(most, open);
    setTimeout(() => {
      open -= 1;
      response.end(NOTHING);
    }, 20);
  });
  const path = 'sites?period=day';
  await ask(path, undefined, other);
  const alone = count;
  world.wait(2 * MINUTE);
  count = 0;
  const all = await Promise.all(
    [path, path, 'now', 'servers?period=day'].map((one) => ask(one, undefined, other)),
  );
  world.wait(-2 * MINUTE);
  await close();

  expect(all.map(({ statusCode }) => statusCode)).toEqual([200, 200, 200, 200]);
  expect(most).toBe(2);
  // `since` of the sites is still known.
  expect(alone).toBe(2);
  expect(count).toBe(1 + 9 + 14);
});

test('stops the other questions when one fails', async () => {
  let isFirst = true;
  let stopped = 0;
  const { other, close } = await standIn((_request, response) => {
    if (isFirst) {
      isFirst = false;
      setTimeout(() => response.writeHead(422).end('{}'), 50);
      return;
    }
    // Never answers.
    response.on('close', () => {
      stopped += 1;
    });
  });
  expect((await ask('servers?period=day', undefined, other)).statusCode).toBe(503);
  await expect.poll(() => stopped).toBe(1);
  await close();
});

test('says with a 503 that Prometheus is away, and answers again when it is back', async () => {
  let answer = { status: 502, body: '<html>nginx</html>' };
  const seen: (string | undefined)[] = [];
  const { other, port, close } = await standIn((request, response) => {
    seen.push(request.headers.authorization);
    response.writeHead(answer.status).end(answer.body);
  });
  const paths = [
    ...['servers', 'projects', 'sites'].map((name) => `${name}?period=day`),
    ...['now', 'container?server=vyoh&name=hello/app'],
  ];
  for (const path of paths) {
    const response = await ask(path, undefined, other);
    expect(response.statusCode).toBe(503);
    expect(response.json().message).toBe('The numbers over time do not answer.');
  }
  expect(seen[0]).toBe(`Basic ${Buffer.from(`pulse:${KEY}`).toString('base64')}`);

  answer = { status: 200, body: NOTHING };
  expect((await ask('sites?period=day', undefined, other)).statusCode).toBe(200);
  // The answer is kept for a minute, so nobody is asked again.
  const asked = seen.length;
  expect((await ask('sites?period=day', undefined, other)).statusCode).toBe(200);
  expect(seen).toHaveLength(asked);
  await close();

  const gone = build({ address: `http://127.0.0.1:${port}`, key: KEY });
  expect((await ask('now', undefined, gone)).statusCode).toBe(503);
  await gone.close();
  const without = build();
  expect((await ask('now', undefined, without)).statusCode).toBe(503);
  await without.close();
});

test('is only for who may read the state, and only for a period that there is', async () => {
  for (const path of ['servers', 'projects', 'sites', 'now', 'container']) {
    expect((await ask(path, keys.get('prometheus'))).statusCode).toBe(401);
  }
  expect((await ask('servers')).statusCode).toBe(400);
  expect((await ask('servers?period=year')).statusCode).toBe(400);
});
