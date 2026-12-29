import { and, eq, gt, gte, isNull, lt, notInArray, or } from 'drizzle-orm';
import type { Db, Transaction } from './db/open.ts';
import { checkPauses, gaps, outages, self, sites } from './db/schema.ts';
import { isOwn } from './rules/gaps.ts';
import type { Verdict } from './rules/judge.ts';
import { HISTORY, KEPT_FOR, NEXT_CHECK_WITHIN } from './rules/limits.ts';
import { join, type Span } from './rules/spans.ts';
import { type Answers, makeAnswers, type Past } from './rules/status.ts';
import { after, between, latest } from './rules/time.ts';
import { type Seen, seenAs } from './rules/visibility.ts';
import { isSite, type Watched } from './rules/watch.ts';
import type { World } from './rules/world.ts';

/** What the database has of one site. */
type Kept = Omit<Past, keyof Seen>;
/** What has to be written, in this order. */
type Writes = ((tx: Transaction) => Promise<unknown>)[];

/**
 * Follows for each site when it was down, and gives what the status page and the console
 * show of that. Undefined until the first check. The facts have the changes too, but also
 * those of one failed check, which is no outage.
 */
export async function keepHistory(
  db: Db,
  { now, lists, self: own }: World,
  { watched, states, network }: Verdict,
): Promise<Answers | undefined> {
  const checked = watched.filter(isSite).flatMap((site) => (site.signal ? [site] : []));
  const newest = checked.map(({ signal }) => signal?.receivedAt ?? now);
  if (newest.length === 0) return undefined;
  const checkedAt = latest(...newest);
  // Side by side and without a transaction: only a round writes these, except a gap after a
  // restore, and most rounds have nothing to write either.
  const { away, paused, known, before } = await readHistory(db, after(now, -HISTORY));

  const writes: Writes = [];
  const unseen = [...away.filter(isOwn), ...paused].map(toSpan);
  if (own.checkedAt && between(own.checkedAt, checkedAt) > NEXT_CHECK_WITHIN) {
    const pause = { from: own.checkedAt, until: checkedAt };
    writes.push((tx) => tx.insert(checkPauses).values(pause).onConflictDoNothing());
    unseen.push(toSpan(pause));
  }
  if (own.checkedAt?.getTime() !== checkedAt.getTime()) {
    writes.push((tx) => tx.update(self).set({ checkedAt }).where(eq(self.id, own.id)));
  }
  if (network.cutOffSince) unseen.push({ from: network.cutOffSince.getTime(), until: Infinity });
  if (between(checkedAt, now) > NEXT_CHECK_WITHIN) {
    unseen.push({ from: checkedAt.getTime(), until: Infinity });
  }
  const holes = join(unseen);

  forgetSites(checked, known, writes);
  // Those of our own list first, and then the projects.
  const rank = new Map(lists.sites.map(({ address }, at) => [address, at]));
  const placeOf = ({ name }: Watched) => rank.get(name.subject ?? '') ?? rank.size;
  const inOrder = checked.toSorted((one, other) => placeOf(one) - placeOf(other));
  const pasts = inOrder.flatMap((site): Past[] => {
    const kept = readSite(site, known, before, writes);
    if (!kept) return [];
    const seen = seenAs(site, states.of(site), holes, now);
    return [{ ...seen, ...followOutages(kept, seen, holes, writes) }];
  });

  if (writes.length > 0) {
    await db.transaction(async (tx) => {
      for (const write of writes) await write(tx);
    });
  }
  return makeAnswers({ now, checkedAt, page: lists.page, pasts, holes });
}

async function readHistory(db: Db, limit: Date) {
  const isRecent = or(isNull(outages.until), gt(outages.until, limit));
  const [away, paused, known, before] = await Promise.all([
    db.select().from(gaps).where(gte(gaps.until, limit)),
    db.select().from(checkPauses).where(gte(checkPauses.until, limit)),
    db.select().from(sites),
    db.select().from(outages).where(isRecent).orderBy(outages.from),
  ]);
  return { away, paused, known, before };
}

const toSpan = ({ from, until }: { from: Date; until: Date }): Span => ({
  from: from.getTime(),
  until: until.getTime(),
});

/** What is not checked any more. Its outages go with it. */
function forgetSites(checked: Watched[], known: (typeof sites.$inferSelect)[], writes: Writes) {
  const addresses = checked.flatMap(({ name }) => name.subject ?? []);
  if (known.every(({ address }) => addresses.includes(address))) return;
  writes.push((tx) => tx.delete(sites).where(notInArray(sites.address, addresses)));
}

function readSite(
  { place, name: { subject: address }, signal }: Watched,
  known: (typeof sites.$inferSelect)[],
  before: Kept['outages'],
  writes: Writes,
): Kept | undefined {
  if (!place || !address || !signal) return undefined;
  const its = before.filter((one) => one.address === address);
  const row = known.find((one) => one.address === address);
  if (row) return { ...row, place, outages: its };
  const added = { address, firstCheckedAt: signal.receivedAt, backAt: null };
  // During a deploy, the version from before can do a round at the same moment.
  writes.push((tx) => tx.insert(sites).values(added).onConflictDoNothing());
  return { ...added, place, outages: its };
}

/** Ends and begins the outages of one site, and gives it as it is after that. */
function followOutages(
  { outages: before, ...site }: Kept,
  now: Seen,
  holes: Span[],
  writes: Writes,
): Kept {
  const { address } = site;
  const its = [...before];
  const isOpen = () => its.at(-1)?.until === null;
  const end = (until: Date) => {
    const last = its.pop();
    if (!last) return;
    const isThis = and(eq(outages.address, address), eq(outages.from, last.from));
    // One that began when nobody could see it any more was none.
    if (until <= last.from) {
      writes.push((tx) => tx.delete(outages).where(isThis));
      return;
    }
    writes.push((tx) => tx.update(outages).set({ until }).where(isThis));
    its.push({ ...last, until });
  };

  const from = its.at(-1)?.from.getTime() ?? 0;
  const hole = holes.find(({ until }) => until > from);
  if (isOpen() && hole) end(new Date(hole.from));
  if (now.state !== 'down') {
    if (isOpen()) end(now.since);
  } else if (!isOpen()) {
    const added = { address, from: now.since, until: null };
    writes.push((tx) => tx.insert(outages).values(added).onConflictDoNothing());
    // Only now, so that a quiet round does not look for them.
    writes.push((tx) => forgetOld(tx, now.since));
    its.push(added);
  }
  const last = its.at(-1);
  if (now.state !== 'up' || !last || (site.backAt && site.backAt > last.from)) {
    return { ...site, outages: its };
  }
  const backAt = now.since;
  writes.push((tx) => tx.update(sites).set({ backAt }).where(eq(sites.address, address)));
  return { ...site, backAt, outages: its };
}

async function forgetOld(tx: Transaction, now: Date): Promise<void> {
  const old = after(now, -KEPT_FOR);
  await tx.delete(outages).where(lt(outages.until, old));
  await tx.delete(checkPauses).where(lt(checkPauses.until, old));
}
