import type { Context } from './problems.ts';
import { between, earliest } from './time.ts';
import { isCertificate, type Watched } from './watch.ts';

export type Certificate = { serial: string; issued: string; expires: string };

/**
 * Certbot renews with a third of the time left. A share and not a number of days,
 * because Let's Encrypt is shortening its certificates.
 */
const LEFT_TO_WARN = 1 / 4;

export function hasToBeRenewed({ issued, expires }: Certificate, now: Date): boolean {
  const [from, until] = [new Date(issued), new Date(expires)];
  return between(now, until) < between(from, until) * LEFT_TO_WARN;
}

// Only the check of a site writes these.
export const certificateOf = ({ data }: { data: Record<string, unknown> }) => data as Certificate;
const keyFor = (one: Watched) => one.signal && `certificate ${certificateOf(one.signal).serial}`;

/** Several sites can have the same certificate, and then it is one problem. */
export function findCertificateProblems({ watched, states, board, world }: Context): void {
  const all = watched.filter(isCertificate);
  for (const { key, kind, parts } of world.open) {
    if (kind !== 'certificate-runs-out') continue;
    const its = all.filter(({ name }) => parts.some(({ subject }) => subject === name.subject));
    if (its.length > 0) board.known.add(key);
    if (its.some((one) => states.of(one).state === 'unknown')) board.stay.add(key);
  }
  const old = all.filter((one) => states.of(one).state === 'failed');
  for (const key of new Set(old.map(keyFor))) {
    const its = old.filter((one) => keyFor(one) === key);
    const [first] = its;
    if (!key || !first) continue;
    board.problems.set(key, {
      kind: 'certificate-runs-out',
      subject: first.name.subject,
      server: first.place?.server ?? null,
      since: earliest(...its.map((one) => states.of(one).since)),
      parts: its.map(({ name }) => name),
      opens: true,
    });
  }
}
