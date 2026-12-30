import * as z from 'zod/mini';

/** What `GET /api/runs` answers. */
export const runsSchema = z.object({
  runs: z
    .array(
      z.object({
        source: z.string(),
        type: z.string(),
        subject: z.string(),
        server: z
          .nullable(z.string())
          .check(z.describe('Where its sender runs. null when that is on no server of ours.')),
        time: z.iso
          .datetime()
          .check(
            z.describe('By the clock of the sender, and never later than when pulse heard it.'),
          ),
        outcome: z.enum(['ok', 'failed', 'skipped']),
        text: z.nullable(z.string()),
        deployNumber: z.nullable(z.int()).check(z.describe('Only of a deploy.')),
        databases: z
          .nullable(z.array(z.record(z.string(), z.unknown())))
          .check(z.describe('Only of a night of backups, as GET /api/facts has it.')),
      }),
    )
    .check(
      z.describe(
        'The deploys and the jobs of the last 30 days, the newest first. A job is all that is not about how a server, a container, a site, a certificate, a disk or a collector is. The collecting of Prism, which is every hour, is left out too.',
      ),
    ),
});
