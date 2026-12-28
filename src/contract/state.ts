import * as z from 'zod/mini';

const moment = () => z.iso.datetime();
const orNull = <Schema extends z.ZodMiniType>(schema: Schema, about: string) =>
  z.nullable(schema).check(z.describe(about));

const signalName = {
  source: z.string(),
  type: z.string(),
  subject: orNull(z.string(), 'null when nothing was heard yet.'),
};

const about = {
  id: z.string(),
  // No list of its values: a new one would count as a break of this contract.
  kind: z
    .string()
    .check(
      z.describe(
        'What is wrong. More can come, so show one that you do not know by its subject and its parts.',
      ),
    ),
  subject: orNull(z.string(), 'The project, server, group, address or database.'),
  server: orNull(z.string(), 'null for what runs on no server of ours.'),
  since: moment().check(z.describe('When it began, as far as pulse can tell.')),
  openedAt: moment().check(z.describe('When pulse was sure.')),
  parts: z
    .array(z.object(signalName))
    .check(
      z.describe(
        'Every signal that this one problem explains. With "failed" and "late", the first is what it is about.',
      ),
    ),
};

const problem = z.object({
  ...about,
  message: z
    .string()
    .check(
      z.describe(
        '"sent" when the owner was told, "waiting" when a message has yet to leave, and "none" when there is no message for this kind. More can come.',
      ),
    ),
});

const signal = z.object({
  ...signalName,
  server: orNull(z.string(), 'null for what runs on no server of ours.'),
  project: orNull(z.string(), 'null for what belongs to no project.'),
  state: z
    .enum(['fine', 'failed', 'late', 'unknown'])
    .check(z.describe('As the last round left it, so the fact can be a few seconds newer.')),
  why: orNull(z.string(), 'What the state alone does not say. More can come.'),
  since: orNull(moment(), 'When this state began. null until the first round after it was heard.'),
  lastOkAt: orNull(moment(), 'The last time that it was good.'),
  fact: z
    .nullable(
      z.object({
        id: z.string(),
        time: moment(),
        receivedAt: moment().check(
          z.describe('When pulse heard it last. Its sender can send it again.'),
        ),
        outcome: z.enum(['ok', 'failed', 'skipped']),
        nextBefore: z.nullable(moment()),
        text: z.nullable(z.string()),
        data: z
          .record(z.string(), z.unknown())
          .check(z.describe('Everything else that the sender said, as it said it.')),
      }),
    )
    .check(z.describe('The newest one. null when nothing was heard yet.')),
});

/** What `GET /api/state` answers. */
export const stateSchema = z.object({
  lastRoundAt: orNull(
    moment(),
    'When pulse last worked this out. When that is long ago, everything is unknown.',
  ),
  problems: z.array(problem).check(z.describe('What is open now, the oldest first.')),
  missed: z
    .array(z.object({ ...about, closedAt: moment() }))
    .check(
      z.describe(
        'Of the last 7 days, what was over before its message could leave, the newest first. The owner was not told.',
      ),
    ),
  signals: z.array(signal),
});

export type State = z.infer<typeof stateSchema>;
