import { and, gte, inArray, lte } from 'drizzle-orm';
import type { Transaction } from './db/open.ts';
import { gaps } from './db/schema.ts';
import { isOwn } from './rules/gaps.ts';
import { earliest, latest } from './rules/time.ts';
import type { Gap } from './rules/world.ts';

// What tells the owner most comes first.
const REASONS: Gap['reason'][] = ['restored', 'cut-off', 'stopped'];

/**
 * Keeps a time in which facts could not come in, or from which they were lost. When
 * pulse itself was the reason, it becomes one with those that it touches. After a
 * restore there are two: pulse sees a gap since the dump, and then hears of the restore.
 */
export async function addGap(tx: Transaction, gap: Omit<Gap, 'id'>): Promise<void> {
  if (!isOwn(gap)) {
    await tx.insert(gaps).values(gap);
    return;
  }
  const touching = await tx
    .select()
    .from(gaps)
    .where(and(lte(gaps.from, gap.until), gte(gaps.until, gap.from), inArray(gaps.reason, REASONS)))
    .orderBy(gaps.from);
  const all = [gap, ...touching];
  const from = earliest(...all.map((one) => one.from));
  const until = latest(...all.map((one) => one.until));
  const reason = REASONS.find((each) => all.some((one) => one.reason === each)) ?? gap.reason;
  // The oldest one keeps its id, because an open problem can be about it.
  const [first, ...rest] = touching;
  if (rest.length > 0) {
    const ids = rest.map(({ id }) => id);
    await tx.delete(gaps).where(inArray(gaps.id, ids));
  }
  await tx
    .insert(gaps)
    .values({ ...gap, ...(first && { id: first.id }), from, until, reason })
    .onConflictDoUpdate({ target: gaps.id, set: { from, until, reason } });
}
