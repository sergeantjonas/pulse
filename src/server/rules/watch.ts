import { type Lists, ruleFor, senderOf } from '../lists.ts';
import { reportOf } from '../read-data.ts';
import { dueOf, momentOf, OWN_SOURCE, SITE, WAY_OUT } from './fact.ts';
import { A_DAY_AND_A_BIT } from './limits.ts';
import { after } from './time.ts';
import { keyOf, type Signal, type SignalName, type World } from './world.ts';

/** One thing that pulse has a state for. */
export type Watched = {
  key: string;
  name: SignalName;
  /** Where it runs, when that is one of ours. */
  server: string | undefined;
  project: string | undefined;
  group: string | undefined;
  /** Its newest fact, with what the last round thought of it. Null when nothing was heard yet. */
  signal: Signal | null;
  /** What the last round thought. */
  before: Pick<Signal, 'state' | 'since' | 'why'>;
  /** Since when pulse waits for the first one. Only without a fact. */
  addedAt: Date | null;
  due: Date | null;
};

type Place = { server?: string | undefined; project?: string; group?: string | undefined };

export const isReport = ({ name }: Watched) => name.type === 'gg.vyoh.server';
export const isSite = ({ name }: Watched) => name.source === OWN_SOURCE && name.type === SITE;

/**
 * Everything that counts now. What belonged to a project that left the list, to a
 * container that is gone or to a sender that stopped for good, does not.
 */
export function watch({ lists, signals, awaited }: Pick<World, 'lists' | 'signals' | 'awaited'>) {
  // What need not come on time has no moment of its own, so there it is that of its sender.
  const addedAt = (source: string, type: string) => {
    const its = awaited.filter((one) => one.source === source);
    return (its.find((one) => one.type === type) ?? its[0])?.addedAt;
  };
  const isListed = ({ source, type, receivedAt }: Signal) => {
    if (ruleFor(senderOf(lists, source), type) === undefined) return false;
    // One that comes back on the list starts again.
    const since = addedAt(source, type);
    return since === undefined || receivedAt >= since;
  };
  const listed = signals.filter(isListed);
  // When two name the same project, the last one decides on which server that is. So one
  // of a server that reports comes after one of a server that fell silent.
  const lives = ({ state }: Signal) => Number(state === 'fine' || state === 'failed');
  const reports = listed
    .filter(({ type }) => type === 'gg.vyoh.server')
    .sort((one, other) => lives(one) - lives(other) || (one.subject < other.subject ? -1 : 1));
  const sites = placesOfSites(lists, reports);

  const watched: Watched[] = [];
  const add = (signal: Signal, place: Place) => {
    const { source, type, subject, state, since, why } = signal;
    const name = { source, type, subject };
    watched.push({
      key: keyOf(name),
      name,
      signal,
      addedAt: null,
      due: dueOf(signal),
      server: place.server,
      project: place.project,
      group: place.group,
      before: { state, since, why },
    });
  };
  for (const signal of signals.filter(({ source }) => source === OWN_SOURCE)) {
    const place = sites.get(signal.subject);
    if (signal.type === SITE && place) add(signal, place);
    // On no server: pulse knows this also while the deployer beside it is silent.
    if (signal.type === WAY_OUT) add(signal, {});
  }
  for (const signal of listed) {
    const server = senderOf(lists, signal.source)?.server;
    const report = reports.find(({ subject }) => subject === server);
    if (!isGone(signal, report)) add(signal, { server, ...projectOf(signal) });
  }

  for (const one of awaited) {
    const { source, type, state, since, why } = one;
    const sender = senderOf(lists, source);
    if (!ruleFor(sender, type)?.nextBefore) continue;
    if (listed.some((signal) => signal.source === source && signal.type === type)) continue;
    const name = { source, type, subject: null };
    watched.push({
      key: keyOf(name),
      name,
      signal: null,
      addedAt: one.addedAt,
      due: after(one.addedAt, A_DAY_AND_A_BIT),
      server: sender?.server,
      project: undefined,
      group: undefined,
      before: { state, since, why },
    });
  }
  return watched;
}

/** Pulse follows only our own addresses in a report, as the certificate does. */
const OWN_ADDRESS = /^(?:[a-z0-9-]+\.)?vyoh\.gg$/;

/** Every site that pulse checks: those on its own list, and the projects that are live. */
function placesOfSites(lists: Lists, reports: Signal[]): Map<string, Place> {
  const places = new Map<string, Place>(
    lists.sites.map(({ address, server, group }) => [address, { server, group }]),
  );
  for (const report of reports) {
    for (const { name, address, live } of reportOf(report).projects) {
      if (live === null || !OWN_ADDRESS.test(address)) continue;
      const known = places.get(address);
      places.set(address, { ...known, server: report.subject, project: name });
    }
  }
  return places;
}

function projectOf({ type, subject }: Signal): { project?: string } {
  if (type === 'gg.vyoh.deploy' || type === 'gg.vyoh.restore') return { project: subject };
  if (type === 'gg.vyoh.container') return { project: subject.split('/')[0] ?? subject };
  return {};
}

/** Whether a newer report of its server no longer names it. Nothing would ever close it. */
function isGone(signal: Signal, report: Signal | undefined): boolean {
  if (!report || momentOf(report) <= momentOf(signal)) return false;
  const { projects, containers } = reportOf(report);
  if (signal.type === 'gg.vyoh.container') {
    return !containers.some(({ name }) => name === signal.subject);
  }
  const { project } = projectOf(signal);
  return project !== undefined && !projects.some(({ name }) => name === project);
}
