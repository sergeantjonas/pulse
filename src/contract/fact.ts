import * as z from 'zod/mini';

const MOST_TEXT = 500;

/**
 * Whether Postgres can keep a text. It takes no NUL and no half of an emoji, which a
 * sender makes when it cuts one off. Unchecked, that looks like a fault of pulse, and
 * the sender would try again without end.
 */
export const canBeKept = (value: string): boolean => !value.includes('\0') && value.isWellFormed();

const text = (most: number) =>
  z
    .string()
    .check(
      z.minLength(1),
      z.maxLength(most),
      z.refine(canBeKept, 'may not contain NUL or half a character'),
    );
const moment = () => z.iso.datetime({ offset: true });
const amount = (about: string) => z.number().check(z.nonnegative(), z.describe(about));

/** What pulse decides on. Everything beside it is kept for the console. */
const said = {
  outcome: z
    .enum(['ok', 'failed', 'skipped'])
    .check(z.describe('"skipped" when the sender decided not to act.')),
  nextBefore: z.optional(
    moment().check(z.describe('The time before which the next fact of this kind has to come.')),
  ),
  text: z.optional(
    text(MOST_TEXT).check(
      z.describe(
        'Why it failed or was skipped. Needed for both, and shown as plain text. Cut a longer one, and not in the middle of an emoji: half a character is refused.',
      ),
    ),
  ),
};

/** A CloudEvent, with the subject and the time that the standard leaves optional. */
const envelope = {
  specversion: z.literal('1.0'),
  id: text(200).check(z.describe('With the source it is unique, so sending it again is no harm.')),
  source: text(100).check(z.describe('The sender, as the list of pulse calls it.')),
  time: moment().check(z.describe('When it happened, by the clock of the sender.')),
};

const fact = <Type extends string, Data extends z.core.$ZodLooseShape>(
  type: Type,
  subject: string,
  data: Data,
  hasGoodSubject = (_subject: string) => true,
) =>
  z.object({
    ...envelope,
    type: z.literal(type),
    subject: text(200).check(
      z.describe(subject),
      z.refine(hasGoodSubject, `is not of the form: ${subject}`),
    ),
    data: z.looseObject({ ...said, ...data }).check(
      z.refine(({ outcome, text }) => outcome === 'ok' || text !== undefined, {
        path: ['text'],
        message: 'has to say why it failed or was skipped',
      }),
    ),
  });

export const OUTSIDE_CHECK = 'healthchecks.io';
const COPIES = 'Backblaze';
const UPDATE_BOT = 'vyoh-updates';
const PORTFOLIO = 'prism';
const WAYS_OUT = ['Discord', OUTSIDE_CHECK];

/** What `POST /api/facts` takes: one of these, each with the fields that pulse reads. */
export const factSchema = z.discriminatedUnion(
  'type',
  [
    fact('gg.vyoh.server', 'The server.', {
      projects: z
        .array(
          z.looseObject({
            name: text(100),
            address: text(200),
            audience: z.optional(
              text(100).check(
                z.describe('Only one for "users" can be on the status page. Left out, it is not.'),
              ),
            ),
            live: z
              .nullable(z.looseObject({ deployNumber: z.int(), commit: text(100) }))
              .check(z.describe('null until a version of it went live.')),
          }),
        )
        .check(z.describe('Every project on the list of this server.')),
      containers: z
        .array(
          z.looseObject({
            name: text(200),
            memory: z.optional(amount('In bytes. Left out for one that does not run.')),
            memoryLimit: z.optional(amount('In bytes. Left out when it has none.')),
            cpuSeconds: z.optional(amount('Since it started. Left out for one that does not run.')),
            restarts: z.optional(amount('As Docker counts them.')),
          }),
        )
        .check(z.describe('Every container on this server, also one that does not run.')),
      disk: z.optional(z.looseObject({ free: amount('In bytes.'), total: amount('In bytes.') })),
      memory: z.optional(
        z.looseObject({ available: amount('In bytes.'), total: amount('In bytes.') }),
      ),
      databases: z
        .array(text(100))
        .check(z.describe('Every database on this server, also of a project that left the list.')),
    }),
    fact(
      'gg.vyoh.container',
      'The project and the container, such as "vyoh-gg/api".',
      {},
      (subject) => /^[^/]+\/[^/]+$/.test(subject),
    ),
    fact('gg.vyoh.deploy', 'The project.', {}),
    fact('gg.vyoh.restore', 'The project whose database was restored.', {
      dumpedAt: moment().check(z.describe('When the dump was made that is the database now.')),
    }),
    fact('gg.vyoh.backups', 'The server.', {
      databases: z
        .array(z.looseObject({ name: text(100) }))
        .check(z.describe('Every database that this round looked at.')),
    }),
    fact(
      'gg.vyoh.drill',
      'Where the copies of databases are that were opened and restored: "Backblaze".',
      {},
      (subject) => subject === COPIES,
    ),
    fact('gg.vyoh.copies', 'The server that keeps copies of the backups of others.', {}),
    fact('gg.vyoh.system-updates', 'The server.', {}),
    fact('gg.vyoh.restart', 'The server. It failed when a restart waits for too long.', {}),
    fact(
      'gg.vyoh.update-bot',
      'The App that opens the pull requests with updates: "vyoh-updates".',
      {},
      (subject) => subject === UPDATE_BOT,
    ),
    fact(
      'gg.vyoh.collecting',
      'The site that collects the apps from their repos: "prism".',
      {},
      (subject) => subject === PORTFOLIO,
    ),
    fact(
      'gg.vyoh.way-out',
      'What tells the owner when pulse cannot: "Discord" or "healthchecks.io".',
      {},
      (subject) => WAYS_OUT.includes(subject),
    ),
  ],
  { error: 'is not a type of fact that pulse knows' },
);

export type Fact = z.infer<typeof factSchema>;
export type FactType = Fact['type'];

/** What `POST /api/facts` answers. The sender can then forget the fact. */
export const acceptedSchema = z.object({
  duplicate: z.boolean().check(z.describe('true when pulse had this fact already.')),
  lastRoundAt: z
    .nullable(z.iso.datetime())
    .check(z.describe('When pulse last worked out what is wrong. An old time means it stopped.')),
  waiting: z
    .nullable(
      z.object({
        since: z.iso.datetime(),
        count: z.int(),
        titles: z
          .array(z.string())
          .check(z.describe('The first ten, with the backslashes that Discord needs.')),
      }),
    )
    .check(
      z.describe(
        'The messages that Discord did not take yet. null when there is none, and for a sender that does not watch pulse.',
      ),
    ),
});
