import * as z from 'zod/mini';

/** How far back, and with it how long one point is. */
export const periodSchema = z.object({
  period: z
    .enum(['day', 'week', 'month'])
    .check(
      z.describe(
        '144 points of 10 minutes, 168 of an hour, or 360 of 2 hours. A month is 30 days.',
      ),
    ),
});

export const containerSchema = z.object({
  server: z.string().check(z.minLength(1), z.maxLength(200)),
  name: z
    .string()
    .check(
      z.minLength(1),
      z.maxLength(200),
      z.describe('As the report of that server names it, such as "hello/app".'),
    ),
});

const list = (about: string) => z.array(z.nullable(z.number())).check(z.describe(about));
const newest = (about: string) => z.nullable(z.number()).check(z.describe(about));
const at = z.nullable(z.iso.datetime()).check(z.describe('When it was measured.'));
const since = z
  .nullable(z.iso.datetime())
  .check(
    z.describe(
      'The first moment with a number in the last 30 days, the same for each period. A null before it is no gap. null when there is none.',
    ),
  );

/** What every answer over time has. */
const time = {
  from: z.iso
    .datetime()
    .check(
      z.describe(
        'Point i is from this moment + i × stepSeconds on, for stepSeconds long. The last one is the last that is complete, and every list is equally long.',
      ),
    ),
  stepSeconds: z.int(),
};

const NOT_MEASURED = 'null when nothing was measured.';

export const serverNumbersSchema = z.object({
  ...time,
  servers: z.array(
    z.object({
      name: z.string(),
      since,
      cores: newest('The newest in the period.'),
      memoryBytes: newest('The newest in the period.'),
      diskBytes: newest('The newest in the period.'),
      processor: list(`The share of all cores that worked, from 0 to 1. ${NOT_MEASURED}`),
      processorHighest: list('The highest minute.'),
      memoryUsedBytes: list('All memory without what programs can still get.'),
      memoryUsedBytesHighest: list('The highest minute.'),
      diskUsedBytes: list('The size without the free room.'),
      receivedBytesPerSecond: list('Over the network card of the server.'),
      receivedBytesPerSecondHighest: list('The highest minute.'),
      sentBytesPerSecond: list('Over the network card of the server.'),
      sentBytesPerSecondHighest: list('The highest minute.'),
    }),
  ),
});

export const projectNumbersSchema = z.object({
  ...time,
  projects: z
    .array(
      z.object({
        name: z.string(),
        server: z.string(),
        onList: z
          .boolean()
          .check(
            z.describe(
              'false for what runs beside the projects of the list, and for one that is gone.',
            ),
          ),
        since,
        memoryUsedBytes: list('Of its containers and its database together.'),
        memoryUsedBytesHighest: list('The highest minute.'),
        processor: list('The share of all cores of its server, from 0 to 1.'),
        processorHighest: list('The highest 5 minutes.'),
      }),
    )
    .check(z.describe('Every project on a list, and each other one with a number in the period.')),
});

export const siteNumbersSchema = z.object({
  ...time,
  sites: z
    .array(
      z.object({
        address: z.string(),
        since,
        answerMs: list(
          'How long its answers took, over a new connection. null while it is down, and that is no gap.',
        ),
      }),
    )
    .check(z.describe('Every address of GET /api/sites.')),
});

export const numbersNowSchema = z.object({
  servers: z.array(
    z.object({
      name: z.string(),
      at,
      processor: newest('From 0 to 1, over the last 5 minutes.'),
      receivedBytesPerSecond: newest('Over the last 5 minutes.'),
      sentBytesPerSecond: newest('Over the last 5 minutes.'),
    }),
  ),
  projects: z.array(
    z.object({
      name: z.string(),
      server: z.string(),
      at,
      processor: newest('The share of all cores of its server, over the last 5 minutes.'),
    }),
  ),
  sites: z.array(
    z.object({
      address: z.string(),
      at,
      answerMs: newest('Its last check. null while it is down.'),
    }),
  ),
});

export const containerNumbersSchema = z.object({
  ...time,
  memoryLimitBytes: newest('null when it has none.'),
  memoryUsedBytes: list(`The last 24 hours. ${NOT_MEASURED}`),
  memoryUsedBytesHighest: list('The highest minute.'),
});

/** When Prometheus did not answer all of it. */
export const noNumbersSchema = z.object({
  statusCode: z.literal(503),
  error: z.string(),
  message: z.string(),
});
