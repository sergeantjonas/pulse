import { pgTable, smallint, timestamp } from 'drizzle-orm/pg-core';

// Every table has to be exported from this file: `pnpm verify` reads them here.

const moment = (name: string) => timestamp(name, { withTimezone: true });

/** What pulse knows about itself, in one row. */
export const self = pgTable('self', {
  id: smallint().primaryKey().default(1),
  /** A gap after this one says that pulse was away. */
  lastRoundAt: moment('last_round_at'),
  /** Since when it reaches nothing outside its own server. */
  cutOffSince: moment('cut_off_since'),
});
