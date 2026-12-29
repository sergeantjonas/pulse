import type { X509Certificate } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { type RequestOptions, request } from 'node:https';
import type { LookupFunction } from 'node:net';
import type { TLSSocket } from 'node:tls';
import type { Db } from './db/open.ts';
import { readSignals } from './db/read.ts';
import type { Lists } from './lists.ts';
import { type NewFact, recordTogether } from './record.ts';
import { type Certificate, certificateOf, hasToBeRenewed } from './rules/certificates.ts';
import { CERTIFICATE, OWN_SOURCE, SITE } from './rules/fact.ts';
import { nameOf } from './rules/gaps.ts';
import { CERTIFICATE_AGAIN, NEXT_CHECK_WITHIN, PATIENCE_WITH_SITES } from './rules/limits.ts';
import type { Place } from './rules/places.ts';
import { after, between, SECOND } from './rules/time.ts';
import { placesToCheck } from './rules/watch.ts';
import type { Signal } from './rules/world.ts';

/** The answer that is expected of a site, unless the list says something else. */
const GOOD = [200, 301, 302];

// Not the lookup of Node: that keeps one of a few threads until the DNS answers, also
// when the visit was given up. The connections to the database need those too.
const resolver = new Resolver({ timeout: 3 * SECOND, tries: 2 });
const lookup: LookupFunction = (host, { all }, done) => {
  const find = async () => {
    const [four, six] = await Promise.allSettled([
      resolver.resolve4(host),
      resolver.resolve6(host),
    ]);
    const found = [
      ...(four.status === 'fulfilled' ? four.value : []).map((address) => ({ address, family: 4 })),
      ...(six.status === 'fulfilled' ? six.value : []).map((address) => ({ address, family: 6 })),
    ];
    if (found.length === 0 && four.status === 'rejected') throw four.reason;
    return found;
  };
  find().then(
    (found) => (all ? done(null, found) : done(null, found[0]?.address ?? '', found[0]?.family)),
    (error) => done(error, ''),
  );
};

// Node goes on to the next address after a quarter of a second, and gives up after the last.
// One lost packet takes a second already.
const PATIENT = { autoSelectFamilyAttemptTimeout: 3 * SECOND };

type Way = {
  patience?: number;
  /** The tests have sites of their own. */
  over?: RequestOptions;
};
type Look = {
  place: Place;
  /** Why it is not good. */
  reason: string | undefined;
  status: number | undefined;
  certificate: Certificate | undefined;
};

/**
 * Makes the function that looks at every site once, at the same moment, and keeps what
 * it found. All of it goes in together, so a round sees the whole of one cause.
 */
export const makeChecker =
  (db: Db, lists: Lists, now: () => Date, way: Way = {}) =>
  async (): Promise<void> => {
    const known = await db.transaction(readSignals, { accessMode: 'read only' });
    const looks = await Promise.all(
      placesToCheck({ lists, ...known }).map((place) => look(place, way)),
    );
    const at = now();
    const facts = looks.flatMap((one) => [
      factOf(one, at),
      ...(factOfCertificate(one, known.signals, at) ?? []),
    ]);
    await recordTogether(db, lists, facts, at);
  };

function factOf({ place: { address }, reason, status }: Look, at: Date): NewFact {
  return {
    source: OWN_SOURCE,
    id: `site/${address}/${at.toISOString()}`,
    type: SITE,
    subject: address,
    time: at,
    outcome: reason === undefined ? 'ok' : 'failed',
    text: reason ?? null,
    nextBefore: after(at, NEXT_CHECK_WITHIN),
    data: status === undefined ? {} : { status },
  };
}

/** Only when it says something new, and once a day. A site that is down shows none. */
function factOfCertificate(
  { place: { address, onlyShowsNetwork }, certificate }: Look,
  signals: Signal[],
  at: Date,
): NewFact[] | undefined {
  if (!certificate || onlyShowsNetwork) return undefined;
  const isOld = hasToBeRenewed(certificate, at);
  const outcome = isOld ? 'failed' : 'ok';
  const before = signals.find(({ type, subject }) => type === CERTIFICATE && subject === address);
  const isKnown =
    before?.outcome === outcome &&
    // After a restore of pulse, say it again.
    before.why !== nameOf({ reason: 'restored' }) &&
    certificateOf(before).serial === certificate.serial &&
    between(before.receivedAt, at) < CERTIFICATE_AGAIN;
  if (isKnown) return undefined;
  return [
    {
      source: OWN_SOURCE,
      id: `certificate/${address}/${at.toISOString()}`,
      type: CERTIFICATE,
      subject: address,
      time: at,
      outcome,
      text: isOld ? 'less than a quarter of its time is left' : null,
      nextBefore: null,
      data: certificate,
    },
  ];
}

/**
 * One visit over a connection of its own, or an old one could hide that nobody new gets
 * in. A redirect is an answer, and is not followed.
 */
function look(place: Place, { patience = PATIENCE_WITH_SITES, over }: Way): Promise<Look> {
  const { address, path = '/', expected = GOOD } = place;
  const { promise, resolve } = Promise.withResolvers<Look>();
  const signal = AbortSignal.timeout(patience);
  const visit = request({
    host: address,
    servername: address,
    path,
    agent: false,
    headers: { 'user-agent': 'pulse' },
    signal,
    lookup,
    ...PATIENT,
    ...over,
  });
  visit.on('response', (response) => {
    const { statusCode: status = 0, socket } = response;
    const read = (socket as TLSSocket).getPeerX509Certificate();
    const reason = expected.includes(status) ? undefined : `it answered ${status}`;
    resolve({ place, reason, status, certificate: read && describe(read) });
    // The rest of the page says nothing more.
    response.destroy();
  });
  // Also after an answer, when the connection breaks off. The first one counts.
  visit.on('error', (error: NodeJS.ErrnoException) => {
    const why = signal.aborted ? `within ${patience / SECOND} seconds` : `(${codeOf(error)})`;
    resolve({
      place,
      reason: `it gave no answer ${why}`,
      status: undefined,
      certificate: undefined,
    });
  });
  visit.end();
  return promise;
}

const codeOf = ({ code, name }: NodeJS.ErrnoException): string => code ?? name;

const describe = ({ serialNumber, validFromDate, validToDate }: X509Certificate): Certificate => ({
  serial: serialNumber,
  issued: validFromDate.toISOString(),
  expires: validToDate.toISOString(),
});
