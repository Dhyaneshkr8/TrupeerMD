import { expect, test } from '@playwright/test';

test('API is healthy and the app shell loads with the seeded samples', async ({ page, request }) => {
  const health = await request.get('/health');
  expect(health.ok()).toBe(true);
  const docs = await (await request.get('/api/documents')).json();
  expect(docs.length).toBeGreaterThanOrEqual(3);
  const res = await page.goto('/');
  expect(res?.ok()).toBe(true);
  await expect(page).toHaveTitle(/.+/);
});
