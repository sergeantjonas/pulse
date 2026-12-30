import { sql } from 'drizzle-orm';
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
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { Kind } from '../rules/board.ts';
import { happenedAt } from './happened-at.ts';

// Every table has to be exported from this file: `pnpm verify` reads them here.

const moment = (name: string) => timestamp(name, { withTimezone: true });

/** What pulse knows about itself, in one row. */
export const self = pgTable('self', {
  id: smallint().primaryKey().default(1),
  /** A gap after this one says that pulse was away. */
  lastRoundAt: moment('last_round_at'),
  /** Since when it reaches nothing outside its own server. */
  cutOffSince: moment('cut_off_since'),
  /** When the sites were last checked, as far as the last round knew. */
  checkedAt: moment('checked_at'),
  /** The last day in Brussels on which it looked whether a reminder had to go out. */
  remindedOn: text('reminded_on'),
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
    index('facts_of_signal').on(table.source, table.type, table.subject, happenedAt(table)),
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
    /** Since when it is off the list. Going back to an older version also does that. */
    leftAt: moment('left_at'),
    ...judged,
  },
  (table) => [primaryKey({ columns: [table.source, table.type] })],
);

/** Every database that a report of its server names, or did until a day ago. */
export const databases = pgTable(
  'databases',
  {
    server: text().notNull(),
    name: text().notNull(),
    /** By a deployer. */
    firstNamedAt: moment('first_named_at').notNull(),
    /** The last nightly round of backups that looked at it. */
    lastBackupAt: moment('last_backup_at'),
    /** Since when no report names it. */
    leftAt: moment('left_at'),
  },
  (table) => [primaryKey({ columns: [table.server, table.name] })],
);

/** Every time that facts could not come in, or were lost. Without a server it was all of them. */
export const gaps = pgTable('gaps', {
  id: uuid().primaryKey().defaultRandom(),
  from: moment('began_at').notNull(),
  until: moment('ended_at').notNull(),
  reason: text({
    enum: ['stopped', 'cut-off', 'restored', 'nothing-arrived', 'server-silent'],
  }).notNull(),
  server: text(),
});

/**
 * When the checks of the sites stood still while pulse did its rounds. Not in the table
 * of gaps: those excuse senders, and this does not.
 */
export const checkPauses = pgTable('check_pauses', {
  from: moment('began_at').primaryKey(),
  until: moment('ended_at').notNull(),
});

/** Every site that is checked now, for its history. One that leaves takes that along. */
export const sites = pgTable('sites', {
  address: text().primaryKey(),
  firstCheckedAt: moment('first_checked_at').notNull(),
  /** The first good check after its last outage. */
  backAt: moment('back_at'),
});

/** Every time that a site was down, as far as pulse saw it. */
export const outages = pgTable(
  'outages',
  {
    address: text()
      .notNull()
      .references(() => sites.address, { onDelete: 'cascade' }),
    /** The first check that failed. */
    from: moment('began_at').notNull(),
    /** Null while it lasts. */
    until: moment('ended_at'),
  },
  (table) => [primaryKey({ columns: [table.address, table.from] })],
);

/** One cause that something is wrong by. */
export const problems = pgTable(
  'problems',
  {
    id: uuid().primaryKey().defaultRandom(),
    /** The same for as long as the cause is, and again when that comes back. */
    key: text().notNull(),
    kind: text().$type<Kind>().notNull(),
    subject: text(),
    server: text(),
    /** When it began, as far as pulse can tell. */
    since: moment('since').notNull(),
    /** The signals that it explains. */
    parts: jsonb().$type<{ source: string; type: string; subject: string | null }[]>().notNull(),
    openedAt: moment('opened_at').notNull(),
    closedAt: moment('closed_at'),
    /** Gone: what it was about no longer exists. Part: another problem explains it. */
    ending: text({ enum: ['solved', 'gone', 'part'] }),
    partOf: uuid('part_of'),
  },
  (table) => [
    // One cause is one problem.
    uniqueIndex('problems_open').on(table.key).where(sql`${table.closedAt} is null`),
    index('problems_closed_at').on(table.closedAt),
  ],
);

/**
 * What Discord has to show. A round says what that is, and `tell.ts` brings Discord up
 * to it. So nothing is lost while Discord is away: the difference stays.
 */
export const messages = pgTable(
  'messages',
  {
    id: uuid().primaryKey().defaultRandom(),
    /** Its row in the table of messages. */
    row: text().notNull(),
    createdAt: moment('created_at').notNull(),
    /** Null for a good fact and for a reminder. */
    problemId: uuid('problem_id').references(() => problems.id, { onDelete: 'cascade' }),
    /** Whether the problem is over. Without a `discordId`, it was before this could leave. */
    isOver: boolean('is_over').notNull().default(false),
    /** What the text was made of. With something else, it is made again. */
    basis: text(),
    title: text().notNull(),
    /** All of it as it has to be, with the title and without the mention. */
    text: text().notNull(),
    /** The same as Discord has it. */
    sentText: text('sent_text'),
    /** What Discord calls it. Null until Discord took it. */
    discordId: text('discord_id'),
    /** When the owner was told. A change of the message does not count. */
    toldAt: moment('told_at'),
    /** When a new message takes its place: the problem came back, and nobody was told. */
    replaceAt: moment('replace_at'),
    /** The one at Discord whose place was taken, until that is removed. */
    replacedId: text('replaced_id'),
    /** Since when Discord has to be told something of it. Null when it has everything. */
    waitsSince: moment('waits_since'),
  },
  (table) => [uniqueIndex('messages_problem').on(table.problemId)],
);
