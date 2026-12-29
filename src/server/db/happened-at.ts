import { type AnyColumn, sql } from 'drizzle-orm';

/**
 * When a fact happened, by the clock of its sender, and never later than it came in: one from
 * the future would stay the newest for ever. `momentOf` says the same, except for what comes
 * every minute. The index only helps a query that asks for exactly this.
 */
export const happenedAt = ({ time, receivedAt }: Record<'time' | 'receivedAt', AnyColumn>) =>
  sql`least(${time}, ${receivedAt})`;
