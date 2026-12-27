import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('says what this is, and does not scroll sideways', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'pulse' })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`has no accessibility errors, ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto('/');

    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations).toEqual([]);
  });
}
