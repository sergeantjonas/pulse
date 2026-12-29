import { isOverdue } from './network.ts';
import type { Span } from './spans.ts';
import type { Judged } from './states.ts';
import type { Watched } from './watch.ts';

/** How a site is for someone who looks at its history. */
export type Seen = {
  state: 'up' | 'down' | 'unknown';
  /** The first check that failed, the check that was good, or when nobody knew any more. */
  since: Date;
};

/**
 * Says that of one site. This differs from its state in a time that pulse did not see:
 * what is down after that has to fail a check first, because an outage never lasts
 * through such a time. With `holes` the times that pulse saw nothing, from `join`.
 */
export function seenAs(site: Watched, { state, since }: Judged, holes: Span[], now: Date): Seen {
  const checkedAt = site.signal?.receivedAt ?? now;
  const last = holes.at(-1);
  if (last?.until === Infinity) return { state: 'unknown', since: new Date(last.from) };
  if (isOverdue(site, now)) return { state: 'unknown', since: checkedAt };
  if (state === 'fine') return { state: 'up', since: checkedAt };
  if (state !== 'failed') return { state: 'unknown', since };
  const failingSince = site.signal?.failingSince ?? checkedAt;
  if (!last || failingSince.getTime() >= last.until) return { state: 'down', since: failingSince };
  if (checkedAt.getTime() >= last.until) return { state: 'down', since: checkedAt };
  return { state: 'unknown', since: new Date(last.from) };
}
