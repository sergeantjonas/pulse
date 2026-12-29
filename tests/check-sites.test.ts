import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { makeChecker } from '../src/server/check-sites.ts';
import * as tables from '../src/server/db/schema.ts';
import type { Site } from '../src/server/lists.ts';
import { makeLookup } from '../src/server/lookup.ts';
import { doRound } from '../src/server/round.ts';
import { hasToBeRenewed } from '../src/server/rules/certificates.ts';
import { DAY, HOUR, MINUTE } from '../src/server/rules/time.ts';
import { makeWorld } from './world.ts';

const world = makeWorld();
const { db, lists } = world;
const { senders } = lists;
const { facts, messages, self, signals } = tables;
const START = new Date('2027-01-10T12:00:00Z');

type Pair = { key: string; cert: string };
const NAMES = ['media', 'locked', 'open', 'api', 'id', 'slow', 'fine', 'a', 'b', 'network'];
/** For the names above, from now on. */
async function makeCertificate(folder: string, days: number): Promise<Pair> {
  const [key, cert] = [join(folder, 'key.pem'), join(folder, 'cert.pem')];
  const made = ['-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', `${days}`];
  const all = ['*.vyoh.gg', ...NAMES.map((name) => `${name}.example`)];
  const names = ['-subj', `/CN=${days} days`, '-addext', `subjectAltName=DNS:${all.join(',DNS:')}`];
  await promisify(execFile)('openssl', ['req', '-x509', ...made, ...names]);
  return { key: await readFile(key, 'utf8'), cert: await readFile(cert, 'utf8') };
}

let folder: string;
let first: Pair;
let second: Pair;
let server: Server;
let asked: string[] = [];
/** What the server says for a path. "hangs" is never. */
let answers: Record<string, number | 'hangs'> = {};
/** How long it takes for each answer, in milliseconds. */
let pause = 0;

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'pulse-sites-'));
  first = await makeCertificate(folder, 90);
  second = await makeCertificate(folder, 900);
  server = createServer(first, (request, response) => {
    asked.push(`${request.headers.host} ${request.url}`);
    const answer = answers[request.url ?? ''] ?? 200;
    if (answer === 'hangs') return;
    setTimeout(() => {
      response.writeHead(answer, { location: 'https://login.example/' }).end('x'.repeat(100_000));
    }, pause);
  });
  await new Promise<void>((done) => {
    server.listen(0, '127.0.0.1', done);
  });
});
afterAll(async () => {
  server.closeAllConnections();
  server.close();
  await rm(folder, { recursive: true });
  await world.close();
});
beforeEach(async () => {
  asked = [];
  answers = {};
  pause = 0;
  lists.sites = [];
  lists.senders = senders;
  server.setSecureContext(first);
  world.setNow(START);
  for (const table of Object.values(tables)) {
    await db.delete(table as never);
  }
});

/** Every address leads to the stand-in here. */
const check = (sites: Site[], trusted = [first.cert, second.cert]) => {
  lists.sites = sites;
  const { port } = server.address() as AddressInfo;
  const over = { host: '127.0.0.1', port, ca: trusted };
  return makeChecker(db as never, lists, world.now, { patience: 300, over })();
};
const heard = async (type = 'gg.vyoh.site') =>
  (await db.select().from(signals).orderBy(signals.subject))
    .filter((one) => one.type === type)
    .map(({ subject, outcome, text }) => [subject, outcome, text]);

test('asks each site for its own path, and does not follow a redirect', async () => {
  answers = { '/health': 200, '/': 302, '/locked': 401, '/old': 404 };
  await check([
    { address: 'media.example' },
    { address: 'locked.example', path: '/locked' },
    { address: 'open.example', path: '/locked', expected: [200, 401] },
    { address: 'api.example', path: '/health', expected: [200] },
    { address: 'id.example', path: '/old' },
  ]);

  expect(await heard()).toEqual([
    ['api.example', 'ok', null],
    ['id.example', 'failed', 'it answered 404'],
    ['locked.example', 'failed', 'it answered 401'],
    ['media.example', 'ok', null],
    ['open.example', 'ok', null],
  ]);
  expect(asked).toHaveLength(5);
  const [kept] = await db.select().from(signals);
  expect(kept).toMatchObject({
    receivedAt: START,
    nextBefore: new Date(START.getTime() + 3 * MINUTE),
  });
});

test('keeps how long a good answer took, and no time for another one', async () => {
  pause = 20;
  answers = { '/broken': 500, '/slow': 'hangs' };
  await check([
    { address: 'fine.example' },
    { address: 'api.example', path: '/broken' },
    { address: 'slow.example', path: '/slow' },
  ]);

  const kept = await db.select().from(signals).orderBy(signals.subject);
  const [api, fine, slow] = kept.filter(({ type }) => type === 'gg.vyoh.site');
  expect(api?.data).toEqual({ status: 500 });
  expect(fine?.data).toEqual({ status: 200, answerMs: expect.any(Number) });
  // A timer can end a bit early.
  expect(fine?.data.answerMs).toBeGreaterThanOrEqual(15);
  expect(slow?.data).toEqual({});
});

test('asks a project for /health, once a version of it is live', async () => {
  const projects = [
    { name: 'hello', address: 'hello.vyoh.gg', live: { deployNumber: 1, commit: 'abc' } },
    { name: 'new', address: 'new.vyoh.gg', live: null },
    { name: 'other', address: 'elsewhere.example', live: { deployNumber: 1, commit: 'abc' } },
  ];
  await world.send(world.fact('deployer.vyoh', 'gg.vyoh.server', 'vyoh', { data: { projects } }));
  // What is good for others is not for a project.
  answers = { '/health': 302 };
  await check([]);

  expect(asked).toEqual([expect.stringMatching(/ \/health$/)]);
  expect(await heard()).toEqual([['hello.vyoh.gg', 'failed', 'it answered 302']]);
});

test('says why there was no answer, and one that hangs does not hold up the others', async () => {
  answers = { '/slow': 'hangs' };
  await check([{ address: 'slow.example', path: '/slow' }, { address: 'fine.example' }]);
  expect(await heard()).toEqual([
    ['fine.example', 'ok', null],
    ['slow.example', 'failed', 'it gave no answer within 0.3 seconds'],
  ]);

  world.wait(MINUTE);
  await check([{ address: 'fine.example' }], []);
  expect(await heard()).toContainEqual([
    'fine.example',
    'failed',
    'it gave no answer (DEPTH_ZERO_SELF_SIGNED_CERT)',
  ]);
});

describe('a site whose DNS', () => {
  type Answer = string[] | string;
  const answer = (one: Answer) =>
    typeof one === 'string'
      ? Promise.reject(Object.assign(new Error(one), { code: one }))
      : Promise.resolve(one);

  test.for<[string, Answer, Answer, string | null]>([
    ['knows one address', ['127.0.0.1'], 'ENODATA', null],
    ['knows both kinds', ['127.0.0.1'], ['::1'], null],
    // Nothing listens there, so it did try that one.
    ['only knows IPv6', 'ENODATA', ['::1'], 'it gave no answer (ECONNREFUSED)'],
    ['only leads to a name without an address', [], [], 'it gave no answer (ENODATA)'],
    ['does so for one of the two', [], 'ENODATA', 'it gave no answer (ENODATA)'],
    ['does not know it', 'ENOTFOUND', 'ENOTFOUND', 'it gave no answer (ENOTFOUND)'],
    ['is slow', 'ETIMEOUT', ['::1'], 'it gave no answer (ETIMEOUT)'],
  ])('%s', async ([, four, six, text], { expect }) => {
    lists.sites = [{ address: 'fine.example' }];
    const { port } = server.address() as AddressInfo;
    const lookup = makeLookup({
      resolve4: (() => answer(four)) as never,
      resolve6: (() => answer(six)) as never,
    });
    // With and without a choice of addresses, Node asks for them in another way.
    for (const autoSelectFamily of [true, false]) {
      world.wait(MINUTE);
      const over = { port, ca: [first.cert], lookup, autoSelectFamily };
      await makeChecker(db as never, lists, world.now, { patience: 1_000, over })();
      expect(await heard()).toEqual([['fine.example', text ? 'failed' : 'ok', text]]);
    }
  });
});

describe('a certificate', () => {
  // As `renewal_overdue` of the old script says it, with an hour on each side.
  test.for([
    [90, 22.5],
    [45, 11.25],
    [6, 1.5],
  ])('of %i days has to be renewed when %f are left', ([days = 0, left = 0]) => {
    const issued = new Date(START);
    const expires = new Date(issued.getTime() + days * DAY);
    const certificate = {
      serial: '1',
      issued: issued.toISOString(),
      expires: expires.toISOString(),
    };
    const at = (ms: number) => new Date(expires.getTime() - left * DAY + ms);

    expect(hasToBeRenewed(certificate, at(-HOUR))).toBe(false);
    expect(hasToBeRenewed(certificate, at(0))).toBe(false);
    expect(hasToBeRenewed(certificate, at(HOUR))).toBe(true);
  });

  const sites = [
    { address: 'a.example', server: 'vyoh' },
    { address: 'b.example', server: 'vyoh' },
    { address: 'network.example', onlyShowsNetwork: true },
  ];
  /** The real clock is that of the certificates. */
  const inDays = (days: number) => world.setNow(new Date(Date.now() + days * DAY));
  const look = async () => {
    // They would be late.
    lists.senders = [];
    await check(sites);
    // Pulse did not go away in between.
    await db.update(self).set({ lastRoundAt: world.now() });
    await doRound(db as never, lists, world.now());
    const headers = { authorization: `Bearer ${world.keys.get('console')}` };
    const response = await world.app.inject({ method: 'GET', url: '/api/state', headers });
    return response
      .json()
      .problems.map((one: { kind: string; subject: string; parts: [] }) => [
        one.kind,
        one.subject,
        one.parts.length,
      ]);
  };

  test('that several sites have is one problem, until it is renewed', async () => {
    inDays(60);
    expect(await look()).toEqual([]);
    // Good news is no message.
    expect(await db.select().from(messages)).toEqual([]);
    inDays(68);
    expect(await look()).toEqual([['certificate-runs-out', 'a.example', 2]]);

    // Sites that are down show no certificate, so it stays what it was.
    answers = { '/': 'hangs' };
    world.wait(MINUTE);
    expect(await look()).toEqual([['certificate-runs-out', 'a.example', 2]]);

    answers = {};
    server.setSecureContext(second);
    world.wait(MINUTE);
    expect(await look()).toEqual([]);
  });

  test('is told by day, with when it runs out', async () => {
    inDays(68);
    await look();
    const [message] = await db.select().from(messages);
    expect(message?.title).toBe('The certificate of a.example was not renewed');
    expect(message?.text).toMatch(
      /^It runs out on \d+ \w+ \d\d:\d\d\. Sites that use it: 2\.\nFirst: `sudo certbot renew` on vyoh$/m,
    );
  });

  test('is kept when it says something new, and once a day', async () => {
    const count = async () =>
      (await db.select().from(facts)).filter(({ type }) => type === 'gg.vyoh.certificate').length;
    inDays(0);
    await check([{ address: 'a.example' }]);
    world.wait(MINUTE);
    await check([{ address: 'a.example' }]);
    expect(await count()).toBe(1);

    server.setSecureContext(second);
    world.wait(MINUTE);
    await check([{ address: 'a.example' }]);
    expect(await count()).toBe(2);
    world.wait(DAY);
    await check([{ address: 'a.example' }]);
    expect(await count()).toBe(3);
  });
});
