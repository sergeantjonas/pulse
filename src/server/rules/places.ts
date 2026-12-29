import type { Lists, Site } from '../lists.ts';
import { reportOf } from '../read-data.ts';
import type { Signal } from './world.ts';

/** One address that pulse checks. */
export type Place = Site & {
  /** The project that lives there, when a deployer names it. */
  project?: string;
  /** Whether everyone may know of it. */
  isPublic: boolean;
};

/** Pulse follows only our own addresses in a report, as the certificate does. */
const OWN_ADDRESS = /^(?:[a-z0-9-]+\.)?vyoh\.gg$/;
/** What every project answers when it works. nginx asks for no password there. */
const OF_PROJECT = { path: '/health', expected: [200] };

/** Every site that pulse checks: those on its own list, and the projects that are live. */
export function placesOfSites({ sites, page }: Lists, reports: Signal[]): Map<string, Place> {
  const places = new Map<string, Place>(
    sites.map((site) => [
      site.address,
      { ...site, isPublic: !site.onlyShowsNetwork && !page.leaveOut.includes(site.address) },
    ]),
  );
  for (const report of reports) {
    for (const { name, address, live, audience } of reportOf(report).projects) {
      if (live === null || !OWN_ADDRESS.test(address)) continue;
      const isPublic = audience === 'users' && !page.leaveOut.includes(name);
      const known = places.get(address) ?? { address, ...OF_PROJECT };
      places.set(address, { ...known, server: report.subject, project: name, isPublic });
    }
  }
  return places;
}
