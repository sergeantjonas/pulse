import { and, asc, inArray } from 'drizzle-orm';
import type { State } from '../src/contract/state.ts';
import { type Status, statusSchema } from '../src/contract/status.ts';
import * as tables from '../src/server/db/schema.ts';
import type { Lists } from '../src/server/lists.ts';
import { record } from '../src/server/record.ts';
import { doRound } from '../src/server/round.ts';
import { hasToBeRenewed } from '../src/server/rules/certificates.ts';
import { CERTIFICATE, OWN_SOURCE, SITE } from '../src/server/rules/fact.ts';
import { DAY, MINUTE, SECOND } from '../src/server/rules/time.ts';
import { makeWorld } from './world.ts';

const STEP = 30 * SECOND;

/** What is out there, for a test to break. */
const healthy = () => ({
  /** Servers whose deployer reports every minute. */
  reporting: new Set(['vyoh', 'vyoh-argus']),
  /** Sites that do not answer. */
  failing: new Set<string>(),
  isChecking: true,
  /** For whom a project is. Left out, its deployer does not say it. */
  audience: { hello: 'users', notes: 'me', pulse: 'users' } as Record<string, string>,
  projects: {
    vyoh: ['hello', 'notes'],
    'vyoh-argus': ['pulse', 'console'],
  } as Record<string, string[]>,
  containers: {
    vyoh: ['hello/app', 'notes/app', 'logs/collector'],
    'vyoh-argus': ['pulse/app', 'console/app'],
  } as Record<string, string[]>,
  /** Left out, a report does not name the disk. */
  disks: {} as Record<string, { free: number; total: number }>,
  /** What else a report says, such as that its server failed. */
  reports: {} as Record<string, { outcome: 'failed'; text: string }>,
  databases: { vyoh: ['hello'], 'vyoh-argus': ['pulse'] } as Record<string, string[]>,
});

/** Two servers with two projects each, three sites elsewhere, and time that passes. */
export function makeSimulation(change: Partial<Lists> = {}) {
  const sites = [
    { address: 'plex.example', group: 'media' },
    { address: 'requests.example', group: 'media' },
    { address: 'elsewhere.example' },
  ];
  const world = makeWorld({ sites, ...change });
  const { app, board, db, lists, fact, send, wait, now, keys } = world;
  let out = healthy();

  const report = (server: string) =>
    fact(`deployer.${server}`, 'gg.vyoh.server', server, {
      data: {
        projects: (out.projects[server] ?? []).map((name) => ({
          name,
          address: `${name}.vyoh.gg`,
          ...(out.audience[name] && { audience: out.audience[name] }),
          live: { deployNumber: 1, commit: 'abc' },
        })),
        containers: (out.containers[server] ?? []).map((name) => ({ name })),
        databases: out.databases[server] ?? [],
        ...(out.disks[server] && { disk: out.disks[server] }),
        ...out.reports[server],
      },
    });

  const addresses = () => [
    ...lists.sites.map(({ address }) => address),
    ...Object.values(out.projects).flatMap((names) => names.map((name) => `${name}.vyoh.gg`)),
  ];

  let checks = 0;
  /** One look at every site, all at the same moment. */
  async function check() {
    for (const address of new Set(addresses())) {
      checks += 1;
      const failed = out.failing.has(address);
      await record(
        db as never,
        lists,
        {
          source: OWN_SOURCE,
          id: `check-${checks}`,
          type: SITE,
          subject: address,
          time: now(),
          nextBefore: new Date(now().getTime() + 3 * MINUTE),
          data: {},
          outcome: failed ? 'failed' : 'ok',
          text: failed ? 'no answer' : null,
        },
        now(),
      );
    }
  }

  /** What a check read of the certificate of a site, with this part of its time left. */
  async function certify(address: string, serial: string, left: number) {
    checks += 1;
    const time = 90 * DAY;
    const expires = now().getTime() + left * time;
    const data = {
      serial,
      issued: new Date(expires - time).toISOString(),
      expires: new Date(expires).toISOString(),
    };
    const isOld = hasToBeRenewed(data, now());
    const outcome = isOld ? 'failed' : 'ok';
    const name = { source: OWN_SOURCE, type: CERTIFICATE, subject: address };
    const said = {
      time: now(),
      nextBefore: null,
      text: isOld ? 'old' : null,
      outcome,
      data,
    } as const;
    await record(db as never, lists, { ...name, id: `check-${checks}`, ...said }, now());
  }

  let afterRound = async () => {};
  async function round() {
    board.show(await doRound(db as never, lists, now()));
    await afterRound();
  }

  async function reportAndCheck() {
    for (const server of out.reporting) await send(report(server));
    if (out.isChecking) await check();
  }

  const state = async (): Promise<State> => {
    const headers = { authorization: `Bearer ${keys.get('console')}` };
    const response = await app.inject({ method: 'GET', url: '/api/state', headers });
    if (response.statusCode !== 200) throw new Error(response.body);
    return response.json();
  };

  const ask = async (url: string, headers = {}): Promise<Status> => {
    const response = await app.inject({ method: 'GET', url, headers });
    if (response.statusCode !== 200) throw new Error(response.body);
    return statusSchema.parse(response.json());
  };

  return {
    ...world,
    /** What everyone sees of the sites. */
    status: () => ask('/api/status'),
    /** What the console sees of them. */
    sites: () => ask('/api/sites', { authorization: `Bearer ${keys.get('console')}` }),
    /** Changes what is out there. */
    get out() {
      return out;
    },
    round,
    certify,
    /** Does this after every round. */
    afterRound: (next: () => Promise<void>) => {
      afterRound = next;
    },
    state,
    tables: Object.values(tables),
    /** Pulse runs, and everything that works reports every minute. */
    async run(minutes: number) {
      for (let step = 1; step <= minutes * 2; step += 1) {
        wait(STEP);
        if (step % 2 === 0) await reportAndCheck();
        await round();
      }
    },
    /** Pulse runs all this time and nothing else happens. Only its end is played. */
    async pass(ms: number) {
      wait(ms - STEP);
      await db.update(tables.self).set({ lastRoundAt: now(), checkedAt: now() });
      // What works has reported every minute until now.
      const { signals } = tables;
      const alive = [...out.reporting].map((server) => `deployer.${server}`);
      if (out.isChecking) alive.push(OWN_SOURCE);
      await db
        .update(signals)
        .set({
          time: now(),
          receivedAt: now(),
          nextBefore: new Date(now().getTime() + 3 * MINUTE),
        })
        .where(
          and(inArray(signals.source, alive), inArray(signals.type, ['gg.vyoh.server', SITE])),
        );
      wait(STEP);
      await reportAndCheck();
      await round();
    },
    /** Pulse does not run. Then it starts, and does its first round. */
    async stop(ms: number) {
      wait(ms);
      await round();
    },
    /** What is open now, such as "late vyoh". */
    async problems() {
      return (await state()).problems.map(({ kind, subject }) => [kind, subject].join(' ').trim());
    },
    /** Every problem that there ever was, with how it ended. */
    async history() {
      const rows = await db
        .select()
        .from(tables.problems)
        .orderBy(asc(tables.problems.openedAt), asc(tables.problems.key));
      return rows.map(({ kind, subject, ending }) =>
        [kind, subject, ending ? `(${ending})` : ''].filter(Boolean).join(' '),
      );
    },
    async signal(type: string, subject: string | null) {
      const found = (await state()).signals.find(
        (one) => one.type === `gg.vyoh.${type}` && one.subject === subject,
      );
      if (!found) throw new Error(`There is no ${type} of ${subject}.`);
      return found;
    },
    /** Everything is fine, and nothing happened before. */
    async reset() {
      out = healthy();
      for (const table of Object.values(tables)) await db.delete(table as never);
      await reportAndCheck();
      for (const server of ['vyoh', 'vyoh-argus']) {
        const names = (out.databases[server] ?? []).map((name) => ({ name }));
        await send(
          fact(`backups.${server}`, 'gg.vyoh.backups', server, { data: { databases: names } }),
        );
      }
      await round();
    },
  };
}
