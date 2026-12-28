import { and, gte, inArray, lte } from 'drizzle-orm';
import type { Transaction } from './db/open.ts';
import { gaps } from './db/schema.ts';
import { earliest, latest } from './rules/time.ts';

export type Gap = typeof gaps.$inferSelect;

const WEIGHT = { stopped: 0, 'cut-off': 1, restored: 2 };

/**
 * Keeps a time in which facts could not come in, or from which they were lost. It
 * becomes one with every gap that it touches: pulse that starts on a restored
 * database first sees a gap since the dump, and hears of the restore after that.
 */
export async function addGap(tx: Transaction, gap: Omit<Gap, 'id'>): Promise<void> {
  const touching = await tx
    .select()
    .from(gaps)
    .where(and(lte(gaps.from, gap.until), gte(gaps.until, gap.from)))
    .orderBy(gaps.from);
  const whole = [gap, ...touching].reduce((one, other) => ({
    from: earliest(one.from, other.from),
    until: latest(one.until, other.until),
    reason: WEIGHT[one.reason] >= WEIGHT[other.reason] ? one.reason : other.reason,
  }));
  const { from, until, reason } = whole;
  // The oldest one keeps its id, because an open problem can be about it.
  const [first, ...rest] = touching;
  if (rest.length > 0) {
    const ids = rest.map(({ id }) => id);
    await tx.delete(gaps).where(inArray(gaps.id, ids));
  }
  await tx
    .insert(gaps)
    .values({ ...(first && { id: first.id }), from, until, reason })
    .onConflictDoUpdate({ target: gaps.id, set: { from, until, reason } });
}
