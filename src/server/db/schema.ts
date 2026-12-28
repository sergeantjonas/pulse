import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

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

/** What a fact says. The newest one of a signal is in both tables below. */
const said = {
  /** By the clock of the sender. */
  time: moment('time').notNull(),
  receivedAt: moment('received_at').notNull(),
  outcome: text({ enum: ['ok', 'failed', 'skipped'] }).notNull(),
  nextBefore: moment('next_before'),
  text: text(),
  /** What pulse decides nothing on, unless a rule says so. */
  data: jsonb().$type<Record<string, unknown>>().notNull(),
};

/** Everything that was reported, as it came in. */
export const facts = pgTable(
  'facts',
  {
    source: text().notNull(),
    id: text().notNull(),
    type: text().notNull(),
    subject: text().notNull(),
    ...said,
  },
  (table) => [
    // Together they are unique, so the second time that a fact comes in is a conflict.
    primaryKey({ columns: [table.source, table.id] }),
    index('facts_received_at').on(table.receivedAt),
  ],
);

/** What a round last thought of it. */
const judged = {
  state: text({ enum: ['fine', 'failed', 'late', 'unknown'] })
    .notNull()
    .default('unknown'),
  since: moment('since'),
  why: text(),
};

/** Each source, type and subject together, with its newest fact. */
export const signals = pgTable(
  'signals',
  {
    source: text().notNull(),
    type: text().notNull(),
    subject: text().notNull(),
    factId: text('fact_id').notNull(),
    ...said,
    /** When it was last good. */
    lastOkAt: moment('last_ok_at'),
    /** How many times in a row it failed, without a gap between them. */
    failures: integer().notNull(),
    failingSince: moment('failing_since'),
    /** Whether this fact said something else than the one before it. */
    isChange: boolean('is_change').notNull(),
    ...judged,
  },
  (table) => [primaryKey({ columns: [table.source, table.type, table.subject] })],
);

/** Since when a sender is on the list, for each type that has to come on time. */
export const awaited = pgTable(
  'awaited',
  {
    source: text().notNull(),
    type: text().notNull(),
    addedAt: moment('added_at').notNull(),
    ...judged,
  },
  (table) => [primaryKey({ columns: [table.source, table.type] })],
);

/** Every database that the newest report of its server names. */
export const databases = pgTable(
  'databases',
  {
    server: text().notNull(),
    name: text().notNull(),
    /** By a deployer. */
    firstNamedAt: moment('first_named_at').notNull(),
    /** The last nightly round of backups that looked at it. */
    lastBackupAt: moment('last_backup_at'),
  },
  (table) => [primaryKey({ columns: [table.server, table.name] })],
);

/** Every time that facts could not come in, or were lost. */
export const gaps = pgTable('gaps', {
  id: uuid().primaryKey().defaultRandom(),
  from: moment('began_at').notNull(),
  until: moment('ended_at').notNull(),
  reason: text({ enum: ['stopped', 'cut-off', 'restored'] }).notNull(),
});
