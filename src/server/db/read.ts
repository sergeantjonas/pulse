import { and, eq } from 'drizzle-orm';
import type { Transaction } from './open.ts';
import { awaited, signals } from './schema.ts';

/** All signals, always in the same order, so the parts of a problem are too. */
export async function readSignals(tx: Transaction) {
  return {
    signals: await tx.select().from(signals).orderBy(signals.source, signals.type, signals.subject),
    awaited: await tx.select().from(awaited).orderBy(awaited.source, awaited.type),
  };
}

export const isSignal = ({
  source,
  type,
  subject,
}: Record<'source' | 'type' | 'subject', string>) =>
  and(eq(signals.source, source), eq(signals.type, type), eq(signals.subject, subject));
