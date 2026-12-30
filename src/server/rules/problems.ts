import { backupsOf } from '../read-data.ts';
import type { Board, Kind } from './board.ts';
import { findCertificateProblems } from './certificates.ts';
import { findDiskProblems } from './disks.ts';
import { isLive, WAY_OUT } from './fact.ts';
import { isLong, isOwn, nameOf } from './gaps.ts';
import {
  A_DAY_AND_A_BIT,
  CATCH_UP,
  DOUBTFUL_AFTER,
  LONGEST_WAIT,
  SETTLE,
  TIME_BETWEEN_PINGS,
} from './limits.ts';
import { justAnswered, type Network } from './network.ts';
import { findSiteProblems } from './site-problems.ts';
import type { States } from './states.ts';
import { after, between, latest } from './time.ts';
import {
  isCertificate,
  isChecked,
  isCollector,
  isDisk,
  isReport,
  isSite,
  type Watched,
} from './watch.ts';
import { keyOf, type World } from './world.ts';

export type Context = {
  world: World;
  watched: Watched[];
  network: Network;
  states: States;
  board: Board;
  isOpen: (key: string) => boolean;
  /**
   * Whether a server may be about to fall silent. Something of it that goes wrong now
   * may be a part of that, so it waits: from `since` on, but not for ever.
   */
  mayFallSilent: (server: string | undefined, since: Date) => boolean;
  /** Whether what began at `since` went down in a time that ended only just now. */
  isSettling: (server: string | undefined, since: Date) => boolean;
};

/** Works out what is wrong, with one problem for each cause. */
export function findProblems(
  world: World,
  watched: Watched[],
  network: Network,
  states: States,
): Board {
  const { now, open, gaps } = world;
  const board: Board = {
    problems: new Map(),
    stay: new Set(),
    partOf: new Map(),
    answering: new Set(),
    known: new Set(['cut-off', 'nothing-arrives', 'checks', ...watched.map(({ key }) => key)]),
  };
  const context: Context = {
    world,
    watched,
    network,
    states,
    board,
    isOpen: (key) => open.some((one) => one.key === key),
    mayFallSilent: (server, since) => {
      const report = watched.find((one) => isReport(one) && one.server === server);
      if (server === undefined || !report?.signal || states.servers.silent.has(server))
        return false;
      // While its report is excused, nobody knows.
      if (states.of(report).state === 'unknown') return true;
      const isDoubtful = between(report.signal.receivedAt, now) > DOUBTFUL_AFTER;
      return isDoubtful && between(since, now) <= LONGEST_WAIT;
    },
    isSettling: (server, since) =>
      gaps.some(
        (gap) =>
          (gap.server === null || gap.server === server) &&
          since >= gap.from &&
          now <= after(gap.until, SETTLE),
      ),
  };

  findSignalProblems(context);
  joinWaysOut(context);
  findServerProblems(context);
  findSiteProblems(context);
  findCertificateProblems(context);
  findDiskProblems(context);
  findDatabaseProblems(context);
  findGapProblems(context);

  if (network.cutOffSince) {
    // Nothing else can be sure now, and no message could leave.
    for (const problem of board.problems.values()) problem.opens = false;
    board.problems.set('cut-off', {
      kind: 'cut-off',
      subject: null,
      server: world.lists.ownServer,
      since: network.cutOffSince,
      parts: [],
      opens: true,
    });
  }
  return board;
}

/** Everything that reports, except whether a server is alive and what has a problem of its own. */
function findSignalProblems({ watched, states, board, network, mayFallSilent, world }: Context) {
  for (const one of watched.filter(
    (each) => !isChecked(each) && !isCertificate(each) && !isDisk(each),
  )) {
    const { state, since } = states.of(one);
    const isSilentReport = isReport(one) && one.signal !== null && state === 'late';
    if (state === 'unknown' || isSilentReport) board.stay.add(one.key);
    if (isSilentReport || (state !== 'failed' && state !== 'late')) continue;
    const waits =
      state === 'late' && (network.mayBeCutOff || mayFallSilent(one.server, one.due ?? since));
    board.problems.set(one.key, {
      kind: state,
      subject: one.name.subject,
      server: one.server ?? null,
      since,
      parts: [one.name],
      opens: !waits,
    });
  }
  // One that was never heard, and then was: solved, or part of what it said first.
  for (const { source, type, leftAt } of world.awaited) {
    // One that left the list never reported, so that is gone, and not solved.
    if (leftAt) continue;
    const key = keyOf({ source, type, subject: null });
    board.known.add(key);
    const first = watched.find(({ name }) => name.source === source && name.type === type);
    if (first?.signal && board.problems.has(first.key)) board.partOf.set(key, first.key);
  }
}

/** Pulse and a deployer use the same check outside. When both cannot, that is one problem. */
function joinWaysOut({ world, watched, states, board, isOpen }: Context) {
  const ways = watched.filter(({ name }) => name.type === WAY_OUT);
  for (const subject of new Set(ways.map(({ name }) => name.subject))) {
    const its = ways.filter(({ name }) => name.subject === subject);
    // One of which nothing new is known stays open, and is still the same problem.
    const wrong = its.filter(
      ({ key }) => board.problems.has(key) || (board.stay.has(key) && isOpen(key)),
    );
    // The one that was told already.
    const main = wrong.find(({ key }) => isOpen(key)) ?? wrong[0];
    if (!main) continue;
    for (const { key } of wrong) {
      if (key === main.key) continue;
      board.problems.delete(key);
      board.partOf.set(key, main.key);
    }
    // When it just works again for the other one, this one hears that with its next ping.
    const mayFollow = its.some((one) => {
      const { state, since } = states.of(one);
      return state === 'fine' && between(since, world.now) <= 2 * TIME_BETWEEN_PINGS;
    });
    const problem = board.problems.get(main.key);
    if (problem && mayFollow) problem.opens = false;
  }
}

/** What the silence of a server means, and of all of them together. */
function findServerProblems(context: Context) {
  const { watched, states, board, network, world, mayFallSilent, isSettling } = context;
  const { silent, down, nothingArrivesSince } = states.servers;
  const reports = watched.filter((one) => isReport(one) && one.signal !== null);
  const isSilent = ({ server = '' }: Watched) => silent.has(server);
  for (const report of reports) {
    board.known.add(`server ${report.server}`);
    if (states.of(report).state !== 'unknown') continue;
    board.stay.add(`server ${report.server}`);
    board.stay.add('nothing-arrives');
  }
  // Being cut off as well does not solve it.
  if (network.cutOffSince) board.stay.add('nothing-arrives');

  if (nothingArrivesSince) {
    const mute = reports.filter(({ server = '' }) => !down.has(server));
    for (const { server } of mute) board.partOf.set(`server ${server}`, 'nothing-arrives');
    board.problems.set('nothing-arrives', {
      kind: 'nothing-arrives',
      subject: null,
      server: world.lists.ownServer,
      since: nothingArrivesSince,
      parts: mute.map(({ name }) => name),
      opens: !network.mayBeCutOff,
    });
  }

  for (const report of reports.filter(isSilent)) {
    const { server = '', signal, due } = report;
    const key = `server ${server}`;
    if (board.partOf.has(key)) continue;
    const others = reports.filter((one) => one !== report && !isSilent(one));
    // When the rest is late as well, the cause may be that nothing arrives.
    const mayBeAll =
      !down.has(server) &&
      others.length > 0 &&
      others.every((one) => mayFallSilent(one.server, due ?? world.now));
    board.problems.set(key, {
      kind: kindOfSilence(context, server),
      subject: server,
      server,
      since: signal?.receivedAt ?? world.now,
      parts: [report.name],
      opens: !(mayBeAll || network.mayBeCutOff || isSettling(undefined, due ?? world.now)),
    });
  }

  // Still none of them reports, but now each has a cause of its own. So that did not end.
  if (!nothingArrivesSince && !board.stay.has('nothing-arrives') && reports.every(isSilent)) {
    const cause = reports.find(({ server = '' }) => down.has(server)) ?? reports[0];
    if (cause) board.partOf.set('nothing-arrives', `server ${cause.server}`);
  }
}

/** Whether the server is down, or only its deployer. Its sites say so, and nothing else can. */
function kindOfSilence({ watched, states, world }: Context, server: string): Kind {
  if (states.servers.down.has(server)) return 'server-down';
  // Pulse runs on that one.
  if (server === world.lists.ownServer) return 'deployer-silent';
  const its = watched.filter((one) => isSite(one) && one.server === server);
  if (its.some((site) => justAnswered(site, world.now))) return 'deployer-silent';
  // While they do not tell, it is what it was.
  return world.open.find(({ key }) => key === `server ${server}`)?.kind ?? 'server-silent';
}

/**
 * A database that the deployer names, and that the nightly rounds do not know. Only
 * when those rounds are fine: with another state, that is the problem.
 */
function findDatabaseProblems({ watched, states, board, world }: Context) {
  for (const { server, name, firstNamedAt, lastBackupAt, leftAt } of world.databases) {
    const key = `database ${server} ${name}`;
    const rounds = watched.find(
      (one) => one.name.type === 'gg.vyoh.backups' && one.server === server,
    );
    // Without its server on the list, nothing would ever close it.
    if (!watched.some((one) => isReport(one) && one.server === server)) continue;
    board.known.add(key);
    // One that no report names may be removed, or that report was not complete. And without
    // good rounds, nothing can be said about one database.
    if (leftAt || !rounds?.signal || states.of(rounds).state !== 'fine') {
      board.stay.add(key);
      continue;
    }
    if (backupsOf(rounds.signal).databases.some((one) => one.name === name)) continue;
    const since = lastBackupAt ? latest(firstNamedAt, lastBackupAt) : firstNamedAt;
    const due = after(since, A_DAY_AND_A_BIT);
    if (world.now <= due) continue;
    board.problems.set(key, {
      kind: 'database-without-backup',
      subject: name,
      server,
      since,
      parts: [],
      opens: true,
    });
  }
}

/** A time in which facts can have been lost, for as long as something is unknown by it. */
function findGapProblems({ watched, states, board, world, isOpen }: Context) {
  for (const gap of world.gaps) {
    const { reason } = gap;
    if (reason === 'server-silent' || !isLong(gap)) continue;
    const key = `gap ${gap.id}`;
    board.known.add(key);
    // Without what comes every minute, a certificate, a disk and a collector, which pulse
    // soon looks at again, and what was wrong before: that is a problem already.
    const parts = watched.filter(
      (one) =>
        states.of(one).gap?.id === gap.id &&
        !isLive(one.name.type) &&
        !isCertificate(one) &&
        !isDisk(one) &&
        !isCollector(one) &&
        !isOpen(one.key),
    );
    const canCatchUp = world.now <= after(gap.until, CATCH_UP);
    // Also when nothing is late: until then, that is not known.
    if (parts.length === 0 && !canCatchUp) continue;
    board.problems.set(key, {
      kind: nameOf({ reason }),
      subject: null,
      server: world.lists.ownServer,
      since: gap.from,
      parts: parts.map(({ name }) => name),
      // That nothing arrived was told already, so this is only about what is still missing.
      opens: isOwn(gap) || !canCatchUp,
    });
  }
}
