import { eq } from 'drizzle-orm';
import type { Transaction } from './db/open.ts';
import { self } from './db/schema.ts';

export type Self = typeof self.$inferSelect;

/**
 * Reads what pulse knows about itself, and makes every other fact and round wait
 * until this transaction ends. So a round sees a fact whole or not at all, and two
 * facts about the same thing cannot overwrite each other. A few come in per minute,
 * and each takes some milliseconds.
 */
export async function lockSelf(tx: Transaction): Promise<Self> {
  const read = () => tx.select().from(self).where(eq(self.id, 1)).for('update');
  const [row] = await read();
  if (row) return row;
  // Only the very first time.
  await tx.insert(self).values({}).onConflictDoNothing();
  const [made] = await read();
  if (!made) throw new Error('Pulse has no row about itself.');
  return made;
}
