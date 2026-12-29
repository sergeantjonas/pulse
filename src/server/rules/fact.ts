import { LARGEST_CLOCK_ERROR } from './limits.ts';
import { after, between, earliest } from './time.ts';

/** What pulse reports itself: one check of one site. */
export const SITE = 'gg.vyoh.site';
export const OWN_SOURCE = 'pulse';
/** What pulse read of the certificate of a site, when that says something new. */
export const CERTIFICATE = 'gg.vyoh.certificate';
/** Whether the disk of a server fills up. Pulse works that out from the reports. */
export const DISK = 'gg.vyoh.disk';
/** Whether the collector of a server sends its numbers. Pulse sees that in Prometheus. */
export const COLLECTOR = 'gg.vyoh.collector';
/** Whether something that tells the owner beside pulse works. */
export const WAY_OUT = 'gg.vyoh.way-out';

// These come every minute. When one does not arrive, the next one says more, so it
// is not sent again. Of these pulse keeps only what changed.
const LIVE: ReadonlySet<string> = new Set(['gg.vyoh.server', SITE]);

export type Said = {
  type: string;
  time: Date;
  receivedAt: Date;
  outcome: 'ok' | 'failed' | 'skipped';
  nextBefore: Date | null;
};

export const isLive = (type: string): boolean => LIVE.has(type);

/** An old time on something that is sent only once means that the clock is wrong. */
export const isClockOff = ({ type, time, receivedAt }: Said): boolean =>
  isLive(type) && Math.abs(between(time, receivedAt)) > LARGEST_CLOCK_ERROR;

export const saysFailed = (fact: Said): boolean => fact.outcome === 'failed' || isClockOff(fact);

/**
 * When it happened, for telling which of two facts is the newest. Never later than
 * it came in: after one fact from the future, no later one would count.
 */
export function momentOf({ type, time, receivedAt }: Said): Date {
  return isLive(type) ? receivedAt : earliest(time, receivedAt);
}

/** The time after which the next one is late, by the clock of pulse. */
export function dueOf({ type, time, receivedAt, nextBefore }: Said): Date | null {
  if (!nextBefore) return null;
  // With the sender's own clock, a server whose clock is slow would always be late.
  if (isLive(type)) return after(receivedAt, between(time, nextBefore));
  return nextBefore;
}
