import * as z from 'zod/mini';

const moment = (about: string) => z.iso.datetime().check(z.describe(about));

const span = z.object({
  from: moment('When it began.'),
  until: z.nullable(z.iso.datetime()).check(z.describe('null while it lasts.')),
});

const site = z.object({
  name: z.string().check(z.describe('What the page calls it: mostly its address.')),
  address: z
    .nullable(z.string())
    .check(z.describe('Without https. null for sites that are one line together.')),
  group: z.string().check(z.describe('The id of a group.')),
  state: z
    .enum(['up', 'down', 'unknown'])
    .check(z.describe('"down" after three failed checks in a row.')),
  since: moment(
    'For "down" the first check that failed, for "unknown" when that began, and for "up" the first good check after the last outage, or `watchedFrom` when there was none.',
  ),
  watchedFrom: moment('The first check, or 90 days ago when that is later.'),
  outages: z
    .array(span)
    .check(
      z.describe(
        'Of the last 90 days, the oldest first, without overlap. At most 300: with more, the oldest are left out and `watchedFrom` is later.',
      ),
    ),
});

/** What `GET /api/status` and `GET /api/sites` answer. */
export const statusSchema = z.object({
  now: moment('The clock of pulse when it sent this. The rest can come from its memory.'),
  checkedAt: moment('When pulse last checked the sites. An old time means that nobody knows.'),
  groups: z
    .array(z.object({ id: z.string(), name: z.string() }))
    .check(z.describe('In the order of the page.')),
  sites: z.array(site),
  gaps: z
    .array(span)
    .check(
      z.describe(
        'When nobody knows how the sites were, the oldest first, without overlap. An outage ends where one begins.',
      ),
    ),
});

/** Before the first check. */
export const noStatusSchema = z.object({
  statusCode: z.literal(503),
  error: z.string(),
  message: z.string(),
});

export type Status = z.infer<typeof statusSchema>;
