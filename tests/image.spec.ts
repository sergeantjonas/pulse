import { expect, test } from '@playwright/test';

// What a deploy and a browser's cache rely on, asked of the built image. The
// API tests cannot see this: they run without the image and without the page.

test('/health names the commit and the deploy number that run', async ({ request }) => {
  const response = await request.get('/health');

  expect(await response.json()).toEqual({
    status: 'ok',
    commit: process.env.EXPECTED_COMMIT,
    deployNumber: Number(process.env.EXPECTED_DEPLOY_NUMBER),
  });
});

test('the page is checked on every visit, and its files are kept', async ({ request }) => {
  const headers = { 'accept-encoding': 'br' };
  const page = await request.get('/', { headers });
  expect(page.headers()).toMatchObject({
    'cache-control': 'no-cache',
    'content-encoding': 'br',
  });

  const files = [...(await page.text()).matchAll(/href="(\/assets\/[^"]+)"/g)];
  expect(files.length).toBeGreaterThan(0);
  for (const [, address = ''] of files) {
    const file = await request.get(address, { headers });
    expect(file.headers()).toMatchObject({
      'cache-control': expect.stringContaining('immutable'),
      'content-encoding': 'br',
    });
  }
});

test('a missing file is a 404 and not the page', async ({ request }) => {
  const response = await request.get('/assets/missing.js');

  expect(response.status()).toBe(404);
  expect(response.headers()).toMatchObject({
    'cache-control': 'no-store',
    'content-type': expect.stringContaining('text/plain'),
  });
});

// Also shows that both routes and what they load reached the image.
test('pulse asks everyone for a key', async ({ request }) => {
  const answers = [await request.get('/api/state'), await request.post('/api/facts', { data: {} })];

  for (const answer of answers) {
    expect(answer.status()).toBe(401);
    expect(await answer.json()).toMatchObject({ error: 'Unauthorized' });
  }
});
