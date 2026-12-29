import type { Db } from '../db/open.ts';
import { readSignals } from '../db/read.ts';
import type { Lists } from '../lists.ts';
import { showTime } from '../messages/times.ts';
import { record } from '../record.ts';
import { COLLECTOR, OWN_SOURCE } from '../rules/fact.ts';
import { nameOf } from '../rules/gaps.ts';
import { NUMBERS_TOO_OLD } from '../rules/limits.ts';
import { isOverdue } from '../rules/network.ts';
import { between, SECOND } from '../rules/time.ts';
import { isReport, type Watched, watch } from '../rules/watch.ts';
import { type Ask, onlyAt } from './prometheus.ts';
import { newestOfCollectors } from './questions.ts';

const PATIENCE = 10 * SECOND;
/** As the deployer calls its containers. */
const ITS_CONTAINERS = 'platform_collector/';

/**
 * Makes the function that looks whether each server that reports also sends its numbers. A
 * collector that stops is told by the deployer. One that runs and sends nothing only shows
 * in Prometheus.
 */
export function makeCollectorWatch(db: Db, lists: Lists, ask: Ask) {
  /** Since when a server could have sent something, at every look. */
  const ableSince = new Map<string, Date>();

  return async function look(now: Date): Promise<void> {
    let newest: Map<string, Date>;
    try {
      newest = await readNewest(ask, now);
    } catch (error) {
      // What a collector sent meanwhile waits there, and gets some time to come in.
      ableSince.clear();
      throw error;
    }
    const read = await db.transaction(readSignals, { accessMode: 'read only' });
    const watched = watch({ lists, ...read });
    for (const report of watched.filter(isReport)) {
      const server = report.name.subject;
      if (server === null || !report.signal) continue;
      const last = newest.get(server);
      const isSilent = !last || between(last, now) > NUMBERS_TOO_OLD;
      if (isOverdue(report, now) || isStopped(watched, server)) {
        ableSince.delete(server);
        // Numbers that do come say enough by themselves.
        if (isSilent) continue;
      } else {
        const since = ableSince.get(server) ?? now;
        ableSince.set(server, since);
        // After a restart its report comes first, and the numbers a bit later.
        if (isSilent && between(since, now) < NUMBERS_TOO_OLD) continue;
      }
      const known = read.signals.find(
        ({ source, type, subject }) =>
          source === OWN_SOURCE && type === COLLECTOR && subject === server,
      );
      const outcome = isSilent ? 'failed' : 'ok';
      // After a restore of pulse, say it again.
      const isDoubted = known?.why === nameOf({ reason: 'restored' });
      if ((known?.outcome ?? 'ok') === outcome && !isDoubted) continue;
      const id = `collector/${server}/${now.toISOString()}`;
      const text = last ? `its newest number is of ${withDay(last)}` : NOTHING;
      await record(
        db,
        lists,
        {
          ...{ source: OWN_SOURCE, type: COLLECTOR, subject: server, id, outcome },
          ...{ time: now, nextBefore: null, text: isSilent ? text : null, data: {} },
        },
        now,
      );
    }
  };
}
/** Always with the day: a message of the night leaves the next morning. */
const withDay = (moment: Date) => showTime(moment, new Date(0));
const NOTHING = 'it sent no number in the last 24 hours';

/** When the newest number of each server was measured, in the last 24 hours. */
export async function readNewest(ask: Ask, now: Date): Promise<Map<string, Date>> {
  const found = await ask(newestOfCollectors, onlyAt(now), AbortSignal.timeout(PATIENCE));
  return new Map(
    found.flatMap(({ labels, values: [seconds] }) =>
      labels.server !== undefined && typeof seconds === 'number'
        ? [[labels.server, new Date(Math.round(seconds * SECOND))] as const]
        : [],
    ),
  );
}

/** Whether the deployer says so already: then that is the message. */
const isStopped = (watched: Watched[], server: string): boolean =>
  watched.some(
    ({ name, server: its, signal }) =>
      name.type === 'gg.vyoh.container' &&
      its === server &&
      name.subject?.startsWith(ITS_CONTAINERS) &&
      signal?.outcome === 'failed',
  );
