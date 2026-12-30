import type { OwnKind } from './board.ts';
import { momentOf } from './fact.ts';
import { SAME_MOMENT, TIME_UNTIL_DOWN } from './limits.ts';
import { justFailed } from './network.ts';
import type { Context } from './problems.ts';
import { after, between, earliest, latest } from './time.ts';
import { isSite, type Watched } from './watch.ts';
import { keyOf } from './world.ts';

/**
 * Sites are judged together, because one cause can take down several. What is down
 * goes to the first of these that explains it: a server that is down, a container or
 * a deploy of the same project, everything on one server, and a whole group.
 */
export function findSiteProblems(context: Context): void {
  const { world, watched, states, board, network, mayFallSilent, isSettling } = context;
  const { now, lists } = world;
  const sites = watched.filter(isSite);
  const stateOf = (site: Watched) => states.of(site).state;
  const left = new Set(sites.filter((site) => stateOf(site) === 'failed'));
  /** Nobody knows now, so whatever was open about it stays that. */
  const isUnsure = (site: Watched) => ['unknown', 'late'].includes(stateOf(site));
  for (const site of sites.filter(isUnsure)) board.stay.add(site.key);
  for (const site of sites) if (stateOf(site) === 'fine') board.answering.add(site.key);

  const give = (some: Iterable<Watched>, key: string) => {
    for (const site of [...some].filter((one) => left.has(one))) {
      left.delete(site);
      board.partOf.set(site.key, key);
      board.problems.get(key)?.parts.push(site.name);
    }
  };
  const isWaiting = (site: Watched) =>
    network.mayBeCutOff ||
    isSettling(site.server, states.of(site).since) ||
    mayFallSilent(site.server, after(states.of(site).since, TIME_UNTIL_DOWN));
  /** Down, while the rest of its server or group is one or two checks behind. */
  const isAhead = new Set<Watched>();

  // 1. The server.
  const on = (server: string) => sites.filter((site) => site.server === server);
  for (const server of states.servers.down) {
    board.partOf.set(`sites ${server}`, `server ${server}`);
    give(on(server), `server ${server}`);
  }
  if (board.problems.has('nothing-arrives')) {
    const own = on(lists.ownServer);
    // Both go through the nginx of that server.
    if (own.every((site) => stateOf(site) === 'failed')) {
      board.partOf.set(`sites ${lists.ownServer}`, 'nothing-arrives');
      give(own, 'nothing-arrives');
    }
  }

  // 2. The project.
  for (const site of [...left]) {
    const cause = causeInProject(site, context);
    if (cause !== undefined) give([site], cause);
  }

  // 3. Everything on one server, and 4. a group.
  const findWhole = (members: Watched[], key: string, kind: OwnKind, name: string) => {
    board.known.add(key);
    if (members.length < 2) return;
    const waiting = members.filter((site) => left.has(site));
    if (members.every((site) => stateOf(site) === 'failed')) {
      // Part of it can be explained already. One that remains is a problem of its own.
      if (waiting.length < 2 && !context.isOpen(key)) return;
      if (waiting.length === 0) return;
      const since = waiting.map((site) => states.of(site).since);
      board.problems.set(key, {
        kind,
        subject: name,
        server: waiting[0]?.server ?? null,
        since: latest(...since),
        parts: [],
        opens: !waiting.some(isWaiting),
      });
      give(waiting, key);
    } else if (members.every((site) => stateOf(site) === 'failed' || isUnsure(site))) {
      board.stay.add(key);
      if (context.isOpen(key)) give(waiting, key);
    } else if (members.every((site) => justFailed(site, now))) {
      for (const site of waiting) isAhead.add(site);
    }
  };
  const servers = new Set(sites.flatMap(({ server }) => server ?? []));
  for (const server of servers) findWhole(on(server), `sites ${server}`, 'sites-down', server);
  const groups = new Set(sites.flatMap(({ group }) => group ?? []));
  for (const group of groups) {
    const members = sites.filter((site) => site.group === group);
    const ofServer = members
      .map(({ key }) => board.partOf.get(key))
      .find((key) => key !== undefined && /^(?:server|sites) |^nothing-arrives$/.test(key));
    const isWhole = members.every((site) => stateOf(site) === 'failed');
    // When both are down, it is the problem of the server.
    if (isWhole && ofServer !== undefined) {
      board.partOf.set(`group ${group}`, ofServer);
      give(members, ofServer);
    }
    findWhole(members, `group ${group}`, 'group-down', group);
  }

  for (const site of left) {
    board.problems.set(site.key, {
      kind: 'failed',
      subject: site.name.subject,
      server: site.server ?? null,
      since: states.of(site).since,
      parts: [site.name],
      opens: !(isAhead.has(site) || isWaiting(site)),
    });
  }

  // One of several sites is over when one of them answers. When none does, others explain them now.
  for (const { key, kind, subject } of world.open) {
    if (kind !== 'sites-down' && kind !== 'group-down') continue;
    if (board.problems.has(key) || board.partOf.has(key) || board.stay.has(key)) continue;
    const members = sites.filter(
      ({ server, group }) => (kind === 'sites-down' ? server : group) === subject,
    );
    if (members.some((site) => stateOf(site) === 'fine')) continue;
    const down = members.find((site) => stateOf(site) === 'failed');
    if (down) board.partOf.set(key, board.partOf.get(down.key) ?? down.key);
    else if (members.length > 0) board.stay.add(key);
  }

  // What was part of something stays that until a check says more.
  const explained = new Set<string>();
  for (const { key, parts } of world.open.filter((one) => one.key !== 'checks')) {
    for (const part of parts) {
      const site = sites.find((one) => one.key === keyOf(part));
      if (!site || !isUnsure(site)) continue;
      explained.add(site.key);
      board.problems.get(key)?.parts.push(part);
    }
  }

  // Pulse makes these checks itself, so when they do not come, that is one cause.
  const unchecked = sites.filter((site) => stateOf(site) === 'late');
  if (unchecked.length > 0) {
    board.problems.set('checks', {
      kind: 'checks-late',
      subject: null,
      server: lists.ownServer,
      since: earliest(...unchecked.map((site) => states.of(site).since)),
      parts: unchecked.filter(({ key }) => !explained.has(key)).map(({ name }) => name),
      opens: true,
    });
  } else if (sites.some((site) => stateOf(site) === 'unknown')) {
    board.stay.add('checks');
  }
}

/** An open problem of the same project that explains why its site is down. */
function causeInProject(site: Watched, { watched, states, board, world }: Context) {
  if (site.project === undefined) return undefined;
  const since = states.of(site).since;
  const cause = watched.find(({ key, project, server, name, signal }) => {
    // During a move, both servers can have a project of that name.
    const isSame = project === site.project && server === site.server;
    if (!isSame || signal === null) return false;
    const open = world.open.find((one) => one.key === key);
    const isPart = open?.parts.some((part) => keyOf(part) === site.key) ?? false;
    // Of one that only stays open nothing new is known, such as while its server is
    // silent. So it explains what it did before, and not what went down after that.
    if (!board.problems.has(key)) return board.stay.has(key) && isPart;
    if (name.type === 'gg.vyoh.container') return true;
    if (name.type !== 'gg.vyoh.deploy') return false;
    // It stays open until the next good deploy, also when the old version came back. So
    // it only explains what went down with it, or what it explained already.
    return isPart || between(momentOf(signal), since) <= SAME_MOMENT;
  });
  return cause?.key;
}
