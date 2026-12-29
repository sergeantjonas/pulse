import type { Resolver } from 'node:dns/promises';
import type { LookupFunction } from 'node:net';

/**
 * Finds the addresses of a site for a visit. Not the lookup of Node: that keeps one of a few
 * threads until the DNS answers, also when the visit was given up, and the connections to
 * the database need those too. This one knows only the DNS, and not the file `hosts`.
 */
export const makeLookup =
  (resolver: Pick<Resolver, 'resolve4' | 'resolve6'>): LookupFunction =>
  (host, { all }, done) => {
    find(resolver, host).then(
      ([first, ...rest]) => {
        if (all) done(null, [first, ...rest]);
        else done(null, first.address, first.family);
      },
      (error) => done(error, ''),
    );
  };

type Found = { address: string; family: number };

async function find(
  resolver: Pick<Resolver, 'resolve4' | 'resolve6'>,
  host: string,
): Promise<[Found, ...Found[]]> {
  const [four, six] = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
  // Without this, a DNS that is slow would look like a network without IPv6.
  if (four.status === 'rejected' && four.reason?.code === 'ETIMEOUT') throw four.reason;
  const [first, ...rest] = [
    ...(four.status === 'fulfilled' ? four.value : []).map((address) => ({ address, family: 4 })),
    ...(six.status === 'fulfilled' ? six.value : []).map((address) => ({ address, family: 6 })),
  ];
  if (first) return [first, ...rest];
  if (four.status === 'rejected') throw four.reason;
  // A name that only leads to another one has an answer without an address. Node would
  // throw at an empty list where nobody can catch it, and pulse would stop.
  throw Object.assign(new Error(`${host} has no address.`), { code: 'ENODATA' });
}
