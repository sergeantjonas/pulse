import { isClockOff, momentOf, saysFailed } from './fact.ts';
import { excuseFor, lostBy, nameOf } from './gaps.ts';
import { isDown, isOverdue, justAnswered, type Network } from './network.ts';
import { latest } from './time.ts';
import { isChecked, isReport, isSite, type Watched } from './watch.ts';
import type { Gap, Signal, World } from './world.ts';

export type Judged = {
  state: Signal['state'];
  /** When this state began, as far as pulse can tell. */
  since: Date;
  /** What the state alone does not say. */
  why: string | null;
  /** The gap that excuses it. */
  gap?: Gap;
};

export type Servers = {
  /** Those whose deployer stopped reporting. */
  silent: ReadonlySet<string>;
  /** Of those, the ones of which no site answers either. */
  down: ReadonlySet<string>;
  /** Since when no server reports, when that is not because they are down. */
  nothingArrivesSince: Date | null;
};

type Of = (one: Watched) => Judged;
export type States = { of: Of; servers: Servers };

/**
 * Works out the state of everything. First what every other state depends on: the
 * sites, which pulse checks itself, and the reports, which say that a server lives.
 */
export function judgeStates(world: World, watched: Watched[], network: Network): States {
  const { now } = world;
  const states = new Map<string, Judged>();
  const of: Of = ({ key }) => {
    const judged = states.get(key);
    if (!judged) throw new Error(`${key} has no state yet.`);
    return judged;
  };
  const keep = ({ key, before }: Watched, judged: Judged) => {
    const goesOn = before.state === judged.state && before.why === judged.why;
    states.set(key, { ...judged, since: (goesOn && before.since) || judged.since });
  };

  const reports = watched.filter(isReport);
  const sites = watched.filter(isSite);
  for (const site of watched.filter(isChecked)) keep(site, judgeSite(site, world, network));
  for (const report of reports) keep(report, judge(report, world, network, null));
  const servers = judgeServers(reports, sites, of, world, network);

  for (const one of watched) {
    if (isReport(one) || isChecked(one)) continue;
    const report = reports.find(({ server }) => server === one.server);
    const isSilent = one.server !== undefined && servers.silent.has(one.server);
    keep(
      one,
      isSilent && report && !isHeardSince(one, report, now)
        ? { state: 'unknown', since: report.signal?.receivedAt ?? now, why: 'server-silent' }
        : judge(one, world, network, servers.nothingArrivesSince),
    );
  }
  return { of, servers };
}

/** Whether it came in after its server fell silent. Then only the deployer is, and this counts. */
const isHeardSince = (one: Watched, report: Watched, now: Date): boolean =>
  !isOverdue(one, now) &&
  one.signal !== null &&
  report.due !== null &&
  one.signal.receivedAt > report.due;

function judge(
  one: Watched,
  { now, gaps }: World,
  { cutOffSince }: Network,
  nothingArrivesSince: Date | null,
): Judged {
  const { signal, addedAt, due, before } = one;
  if (due && isOverdue(one, now)) {
    // What was late already stays late, whatever happened after that.
    const wasLate = before.state === 'late' && before.since?.getTime() === due.getTime();
    if (!wasLate) {
      if (cutOffSince) return { state: 'unknown', since: cutOffSince, why: 'cut-off' };
      if (nothingArrivesSince) {
        return { state: 'unknown', since: nothingArrivesSince, why: 'nothing-arrives' };
      }
      const gap = excuseFor(one, gaps, now);
      if (gap) {
        return { state: 'unknown', since: gap.from, why: nameOf(gap), gap };
      }
    }
    return { state: 'late', since: due, why: signal ? null : 'never-heard' };
  }
  if (!signal) return { state: 'unknown', since: addedAt ?? now, why: 'never-heard' };
  const lost = lostBy(one, gaps, now);
  if (lost) return { state: 'unknown', since: lost.from, why: nameOf(lost), gap: lost };
  const since = momentOf(signal);
  if (!saysFailed(signal)) return { state: 'fine', since, why: null };
  const isOnlyClock = isClockOff(signal) && signal.outcome !== 'failed';
  return { state: 'failed', since, why: isOnlyClock ? 'clock' : null };
}

function judgeSite(site: Watched, world: World, network: Network): Judged {
  const { signal, before, server } = site;
  if (!signal || isOverdue(site, world.now) || signal.failures === 0) {
    return judge(site, world, network, null);
  }
  if (network.cutOffSince && server !== world.lists.ownServer) {
    return { state: 'unknown', since: network.cutOffSince, why: 'cut-off' };
  }
  if (isDown(site, world.now)) {
    return { state: 'failed', since: signal.failingSince ?? world.now, why: null };
  }
  // One or two failed checks say nothing yet, so it stays what it was.
  const { state, since, why } = before;
  if (since && state !== 'late') return { state, since, why };
  return { state: 'unknown', since: momentOf(signal), why: null };
}

function judgeServers(
  reports: Watched[],
  sites: Watched[],
  of: Of,
  { now, lists, open }: World,
  { cutOffSince }: Network,
): Servers {
  const heard = reports.filter(({ signal }) => signal !== null);
  const silent = heard.filter((report) => of(report).state === 'late');
  const isServerDown = ({ server }: Watched) => {
    const its = sites.filter((site) => site.server === server);
    // Pulse runs on that one, so it is not down.
    if (server === lists.ownServer || its.length === 0) return false;
    const wasDown = open.some((one) => one.kind === 'server-down' && one.server === server);
    // Then a check that fails says nothing about the server.
    if (cutOffSince) return wasDown;
    if (its.every((site) => isDown(site, now))) return true;
    // After a time without checks, it is still down until a site answers.
    return wasDown && !its.some((site) => justAnswered(site, now));
  };
  const down = silent.filter(isServerDown);
  const mute = silent.filter((report) => !down.includes(report));
  // With only the own server left, it can as well be the deployer there.
  const nothingArrives = !cutOffSince && silent.length === heard.length && mute.length >= 2;
  const names = (some: Watched[]) => new Set(some.map(({ server = '' }) => server));
  return {
    silent: names(silent),
    down: names(down),
    nothingArrivesSince: nothingArrives
      ? latest(...mute.map(({ signal }) => signal?.receivedAt ?? now))
      : null,
  };
}
