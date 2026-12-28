import type { Server } from '@vyoh/server';
import { OUTSIDE_CHECK } from '../contract/fact.ts';
import type { Db } from './db/open.ts';
import { isSignal } from './db/read.ts';
import { self, signals } from './db/schema.ts';
import type { Lists } from './lists.ts';
import { lookAtWaiting } from './messages/waiting.ts';
import { record } from './record.ts';
import { OWN_SOURCE, WAY_OUT } from './rules/fact.ts';
import { AWAY_AFTER, REFUSED_FOR, WAITS_TOO_LONG } from './rules/limits.ts';
import { between, SECOND } from './rules/time.ts';

const PATIENCE = 5 * SECOND;

/** Stops the start when it is wrong. A new version with it is then not live. */
export function readOutsideCheck(env: NodeJS.ProcessEnv): string {
  const address = env.OUTSIDE_CHECK?.trim() ?? '';
  // Never what it is: whoever has it can keep the mail away.
  if (!/^https:\/\/hc-ping\.com\/[0-9a-f-]{36}$/.test(address)) {
    throw new Error('OUTSIDE_CHECK is not the ping address of a check at healthchecks.io.');
  }
  return address;
}

/**
 * Makes the function that tells healthchecks.io that pulse can reach the owner. That sends
 * a mail when neither pulse nor the deployer on `vyoh` says so for 15 minutes.
 */
export function makePinger(
  db: Db,
  lists: Lists,
  address: string,
  log: Server['log'],
  patience = PATIENCE,
) {
  let refusedSince: Date | undefined;

  return async function ping(now: Date): Promise<void> {
    if (!(await canTell(db, lists, now))) {
      // Without a ping nobody knows whether it would be refused.
      refusedSince = undefined;
      return;
    }
    const reason = await ask(address, patience);
    if (reason === undefined) refusedSince = undefined;
    else if (!refusedSince) {
      refusedSince = now;
      log.warn({ reason }, 'healthchecks.io did not take a ping');
    }
    // One that is lost is no harm: the check waits for three.
    if (refusedSince && between(refusedSince, now) < REFUSED_FOR) return;
    await keep(db, lists, now, reason);
  };
}

/** Whether pulse works, and Discord takes what it sends. */
async function canTell(db: Db, lists: Lists, now: Date): Promise<boolean> {
  const [row] = await db.select().from(self);
  if (!row?.lastRoundAt || between(row.lastRoundAt, now) > AWAY_AFTER) return false;
  const waiting = await lookAtWaiting(db, lists, now);
  return !waiting || between(waiting.since, now) < WAITS_TOO_LONG;
}

/** As a fact of pulse itself, and only when it says something new. */
async function keep(db: Db, lists: Lists, now: Date, reason: string | undefined): Promise<void> {
  const name = { source: OWN_SOURCE, type: WAY_OUT, subject: OUTSIDE_CHECK };
  const outcome = reason === undefined ? 'ok' : 'failed';
  const [known] = await db.select().from(signals).where(isSignal(name));
  if (known?.outcome === outcome) return;
  const id = `${OUTSIDE_CHECK}/${now.toISOString()}`;
  const fact = { ...name, id, time: now, outcome, nextBefore: null, text: reason ?? null } as const;
  await record(db, lists, { ...fact, data: {} }, now);
}

/** Returns why it was not taken, if so. */
async function ask(address: string, patience: number): Promise<string | undefined> {
  try {
    const signal = AbortSignal.timeout(patience);
    const response = await fetch(address, { method: 'POST', redirect: 'error', signal });
    const text = (await response.text()).trim();
    // It also says 200 when it does not know the check, with more behind the OK.
    if (response.ok && text === 'OK') return undefined;
    return `it answered ${response.status} ${text.slice(0, 100)}`.trim();
  } catch (error) {
    return `it gave no answer (${error instanceof Error ? error.name : 'unknown'})`;
  }
}
