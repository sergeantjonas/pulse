import * as z from 'zod/mini';

/** What `GET /api/metrics` answers: lines of text, in the form that Prometheus reads. */
export const metricsSchema = z.string();
