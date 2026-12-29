import { ruleFor, senderOf } from '../lists.ts';
import { reportOf } from '../read-data.ts';
import {
  CERTIFICATE,
  COLLECTOR,
  DISK,
  dueOf,
  momentOf,
  OWN_SOURCE,
  SITE,
  WAY_OUT,
} from './fact.ts';
import { A_DAY_AND_A_BIT } from './limits.ts';
import { type Place, placesOfSites } from './places.ts';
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
  /** Of a site and of its certificate. */
  place: Place | undefined;
  /** Its newest fact, with what the last round thought of it. Null when nothing was heard yet. */
  signal: Signal | null;
  /** What the last round thought. */
  before: Pick<Signal, 'state' | 'since' | 'why'>;
  /** Since when pulse waits for the first one. Only without a fact. */
  addedAt: Date | null;
  due: Date | null;
};

type Where = { server?: string | undefined; project?: string; place?: Place };

export const isReport = ({ name }: Watched) => name.type === 'gg.vyoh.server';
/** Every address that pulse checks. */
export const isChecked = ({ name }: Watched) => name.source === OWN_SOURCE && name.type === SITE;
/** One of ours, so not one that only shows whether there is a network. */
export const isSite = (one: Watched) => isChecked(one) && !one.place?.onlyShowsNetwork;
export const isCertificate = ({ name }: Watched) => name.type === CERTIFICATE;
export const isDisk = ({ name }: Watched) => name.type === DISK;
export const isCollector = ({ name }: Watched) => name.type === COLLECTOR;

type Known = Pick<World, 'lists' | 'signals' | 'awaited'>;

/** What of the signals is from who may send it, and the reports among those. */
function readListed({ lists, signals, awaited }: Known) {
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
  return { listed, reports };
}

/** Every address that has to be checked now. */
export const placesToCheck = (known: Known): Place[] => [
  ...placesOfSites(known.lists, readListed(known).reports).values(),
];

/**
 * Everything that counts now. What belonged to a project that left the list, to a
 * container that is gone or to a sender that stopped for good, does not.
 */
export function watch(known: Known): Watched[] {
  const { lists, signals, awaited } = known;
  const { listed, reports } = readListed(known);
  const sites = placesOfSites(lists, reports);

  const watched: Watched[] = [];
  const add = (signal: Signal, where: Where) => {
    const { source, type, subject, state, since, why } = signal;
    const name = { source, type, subject };
    watched.push({
      key: keyOf(name),
      name,
      signal,
      addedAt: null,
      due: dueOf(signal),
      server: where.server,
      project: where.project,
      group: where.place?.group,
      place: where.place,
      before: { state, since, why },
    });
  };
  for (const signal of signals.filter(({ source }) => source === OWN_SOURCE)) {
    const place = sites.get(signal.subject);
    if (signal.type === SITE && place) {
      add(signal, {
        server: place.server,
        ...(place.project && { project: place.project }),
        place,
      });
    }
    // Without a server too: pulse reads it itself.
    if (signal.type === CERTIFICATE && place) add(signal, { place });
    // Without a server, so nothing changes while that one is silent.
    const isOfServer = signal.type === DISK || signal.type === COLLECTOR;
    if (isOfServer && reports.some(({ subject }) => subject === signal.subject)) {
      add(signal, {});
    }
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
      place: undefined,
      before: { state, since, why },
    });
  }
  return watched;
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
