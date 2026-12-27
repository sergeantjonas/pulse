import { afterAll, expect, test } from 'vitest';
import { buildApp } from '../src/server/app.ts';

const app = buildApp({ logger: false });
afterAll(() => app.close());

test('/health is good when the database answers', async () => {
  const response = await app.inject({ method: 'GET', url: '/health' });

  expect(response.statusCode).toBe(200);
});
