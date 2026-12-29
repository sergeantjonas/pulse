import { CHECKS_UNTIL_DOWN } from './limits.ts';
import { latest } from './time.ts';
import { isChecked, type Watched } from './watch.ts';
import type { World } from './world.ts';

/** Whether its next fact should have been here. */
export const isOverdue = ({ due }: Watched, now: Date): boolean => due !== null && now > due;

/** Whether the newest check of a site is one that counts, and failed. */
export const justFailed = (site: Watched, now: Date): boolean =>
  site.signal !== null && !isOverdue(site, now) && site.signal.failures > 0;

export const justAnswered = (site: Watched, now: Date): boolean =>
  site.signal !== null && !isOverdue(site, now) && site.signal.failures === 0;

export const isDown = (site: Watched, now: Date): boolean =>
  justFailed(site, now) && (site.signal?.failures ?? 0) >= CHECKS_UNTIL_DOWN;

export type Network = {
  /** Since when pulse reaches nothing outside its own server. */
  cutOffSince: Date | null;
  /** Everything outside just failed, and not yet often enough to be sure. */
  mayBeCutOff: boolean;
};

/**
 * Whether pulse itself is cut off. Only what is not on its own server can
 * tell: that one can also answer without a network. One site is not enough, because that can be down.
 */
export function lookOutside({ now, lists, self }: World, watched: Watched[]): Network {
  const outside = watched.filter((one) => isChecked(one) && one.server !== lists.ownServer);
  if (outside.length < 2) return { cutOffSince: null, mayBeCutOff: false };
  if (self.cutOffSince) {
    // Ends with the first good answer, and not with a check that did not happen.
    const isBack = outside.some((site) => justAnswered(site, now));
    return { cutOffSince: isBack ? null : self.cutOffSince, mayBeCutOff: false };
  }
  if (outside.every((site) => isDown(site, now))) {
    // Until the last of them failed, something could still be reached.
    const since = outside.map(({ signal }) => signal?.failingSince ?? now);
    return { cutOffSince: latest(...since), mayBeCutOff: false };
  }
  return { cutOffSince: null, mayBeCutOff: outside.every((site) => justFailed(site, now)) };
}
