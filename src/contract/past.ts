import * as z from 'zod/mini';
import { canBeKept } from './fact.ts';

const MOST = 100;

// Postgres refuses the rest, and that would look like a fault of pulse.
const text = (most: number) =>
  z
    .string()
    .check(
      z.minLength(1),
      z.maxLength(most),
      z.refine(canBeKept, 'may not contain NUL or half a character'),
    );

/** Which signal, as `GET /api/state` names it. */
export const signalSchema = z.object({
  source: text(100),
  type: text(100),
  subject: text(200),
  most: z
    ._default(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(MOST)), 30)
    .check(z.describe(`How many at most, up to ${MOST}.`)),
});

/** What `GET /api/facts` answers. */
export const pastSchema = z.object({
  facts: z
    .array(
      z.object({
        id: z.string(),
        time: z.iso
          .datetime()
          .check(
            z.describe(
              'When it happened by the clock of the sender, and never later than when pulse heard it.',
            ),
          ),
        receivedAt: z.iso.datetime(),
        outcome: z.enum(['ok', 'failed', 'skipped']),
        text: z.nullable(z.string()),
        data: z
          .record(z.string(), z.unknown())
          .check(z.describe('Everything else that the sender said, as it said it.')),
      }),
    )
    .check(
      z.describe(
        'Of the last 180 days, the newest first. Of what comes every minute only the changes are kept. Empty for a signal that pulse does not know.',
      ),
    ),
});
