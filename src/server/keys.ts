import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { Holder } from './lists.ts';
import { refuse } from './refuse.ts';

/** What making a key leaves when that failed. A request without a key would fit it. */
const HASH_OF_NOTHING = createHash('sha256').digest('hex');

/** Stops the start when a hash is not one. Otherwise nobody could report any more. */
export function checkHashes(holders: Holder[]): void {
  const wrong = holders.findIndex(({ keyHash }) => !/^[0-9a-f]{64}$/.test(keyHash));
  // Not what it is: that can be the key itself, pasted in the place of its hash.
  if (wrong >= 0) throw new Error(`Number ${wrong + 1} in a list has no SHA-256 hash of its key.`);
  const empty = holders.findIndex(({ keyHash }) => keyHash === HASH_OF_NOTHING);
  if (empty >= 0) throw new Error(`Number ${empty + 1} in a list has the hash of an empty key.`);
}

/** Finds whose key came with a request, and refuses one without a good key. */
export function whoAsks<Known extends Holder>(holders: Known[], request: FastifyRequest): Known {
  const { authorization = '' } = request.headers;
  const key = authorization.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : '';
  const given = createHash('sha256').update(key).digest();
  // All of them are compared, so the time that it takes says nothing about the list.
  const [found] = holders.filter(({ keyHash }) =>
    timingSafeEqual(Buffer.from(keyHash, 'hex'), given),
  );
  if (found) return found;
  // Never the key itself: a wrong one is mostly a good one with a typing error.
  request.log.warn({ length: key.length }, 'a request without a good key');
  throw refuse(401, 'This needs a key: "authorization: Bearer <key>".');
}
