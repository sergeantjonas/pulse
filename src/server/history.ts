import { and, desc, eq, gt, gte, isNull, lt, notInArray, or } from 'drizzle-orm';
import type { Transaction } from './db/open.ts';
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

type Outage = typeof outages.$inferSelect;

/**
 * Follows for each site when it was down, and gives what the status page and the console
 * show of that. Undefined until the first check. The facts have the changes too, but also
 * those of one failed check, which is no outage.
 */
export async function keepHistory(
  tx: Transaction,
  { now, lists, self: own }: World,
  { watched, states, network }: Verdict,
): Promise<Answers | undefined> {
  const checked = watched.filter(isSite).flatMap((site) => (site.signal ? [site] : []));
  const newest = checked.map(({ signal }) => signal?.receivedAt ?? now);
  if (newest.length === 0) return undefined;
  const checkedAt = latest(...newest);
  if (own.checkedAt && between(own.checkedAt, checkedAt) > NEXT_CHECK_WITHIN) {
    const pause = { from: own.checkedAt, until: checkedAt };
    await tx.insert(checkPauses).values(pause).onConflictDoNothing();
  }
  if (own.checkedAt?.getTime() !== checkedAt.getTime()) {
    await tx.update(self).set({ checkedAt }).where(eq(self.id, own.id));
  }

  const unseen = await readUnseen(tx, now);
  if (network.cutOffSince) unseen.push({ from: network.cutOffSince.getTime(), until: Infinity });
  if (between(checkedAt, now) > NEXT_CHECK_WITHIN) {
    unseen.push({ from: checkedAt.getTime(), until: Infinity });
  }
  const holes = join(unseen);

  await followSites(tx, checked, now);
  const seen = new Map(
    checked.map((site) => [site.name.subject ?? '', seenAs(site, states.of(site), holes, now)]),
  );
  await followOutages(tx, seen, holes);

  const limit = after(now, -HISTORY);
  const known = await tx.select().from(sites);
  const its = await tx
    .select()
    .from(outages)
    .where(or(isNull(outages.until), gt(outages.until, limit)))
    .orderBy(outages.from);
  // Those of our own list first, and then the projects.
  const rank = new Map(lists.sites.map(({ address }, at) => [address, at]));
  const placeOf = ({ name }: Watched) => rank.get(name.subject ?? '') ?? rank.size;
  const inOrder = checked.toSorted((one, other) => placeOf(one) - placeOf(other));
  const pasts = inOrder.flatMap(({ place, name: { subject } }): Past[] => {
    const row = known.find(({ address }) => address === subject);
    const now = seen.get(subject ?? '');
    if (!place || !row || !now) return [];
    return [{ ...now, ...row, place, outages: its.filter((one) => one.address === subject) }];
  });
  return makeAnswers({ now, checkedAt, page: lists.page, pasts, holes });
}

/** The times of the last 90 days in which pulse saw no site at all. */
async function readUnseen(tx: Transaction, now: Date): Promise<Span[]> {
  const limit = after(now, -HISTORY);
  const away = await tx.select().from(gaps).where(gte(gaps.until, limit));
  const paused = await tx.select().from(checkPauses).where(gte(checkPauses.until, limit));
  // The others say that a server was silent, and pulse did see the sites then.
  return [...away.filter(isOwn), ...paused].map(({ from, until }) => ({
    from: from.getTime(),
    until: until.getTime(),
  }));
}

async function followSites(tx: Transaction, checked: Watched[], now: Date): Promise<void> {
  const known = new Set((await tx.select().from(sites)).map(({ address }) => address));
  const addresses = checked.flatMap(({ name }) => name.subject ?? []);
  const added = checked.flatMap(({ name: { subject }, signal }) =>
    subject && signal && !known.has(subject)
      ? [{ address: subject, firstCheckedAt: signal.receivedAt }]
      : [],
  );
  // During a deploy, the version from before can do a round at the same moment.
  if (added.length > 0) await tx.insert(sites).values(added).onConflictDoNothing();
  // Its outages go with it.
  if ([...known].some((address) => !addresses.includes(address))) {
    await tx.delete(sites).where(notInArray(sites.address, addresses));
  }
  const old = after(now, -KEPT_FOR);
  await tx.delete(outages).where(lt(outages.until, old));
  await tx.delete(checkPauses).where(lt(checkPauses.until, old));
}

async function followOutages(
  tx: Transaction,
  seen: Map<string, Seen>,
  holes: Span[],
): Promise<void> {
  const last = await tx
    .selectDistinctOn([outages.address])
    .from(outages)
    .orderBy(outages.address, desc(outages.from));
  const known = await tx.select().from(sites);
  for (const { address, backAt } of known) {
    const now = seen.get(address);
    if (!now) continue;
    let newest: Outage | undefined = last.find((one) => one.address === address);
    const hole = newest && holes.find(({ until }) => until > (newest?.from.getTime() ?? 0));
    if (newest?.until === null && hole) newest = await end(tx, newest, new Date(hole.from));
    if (now.state === 'down') {
      if (newest?.until !== null) {
        await tx.insert(outages).values({ address, from: now.since }).onConflictDoNothing();
      }
      continue;
    }
    if (newest?.until === null) newest = await end(tx, newest, now.since);
    if (now.state === 'up' && newest && (!backAt || backAt <= newest.from)) {
      await tx.update(sites).set({ backAt: now.since }).where(eq(sites.address, address));
    }
  }
}

/** One that began when nobody could see it any more was none. */
async function end(
  tx: Transaction,
  { address, from }: Outage,
  until: Date,
): Promise<Outage | undefined> {
  const isThis = and(eq(outages.address, address), eq(outages.from, from));
  if (until <= from) {
    await tx.delete(outages).where(isThis);
    return undefined;
  }
  await tx.update(outages).set({ until }).where(isThis);
  return { address, from, until };
}
