import { expect, test } from '@playwright/test';

test('table: Enter goes down / adds a row, Shift+Enter breaks the line inside the cell', async ({ page }) => {
  const api = page.request;
  const md = '| A | B |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |\n';
  const doc = (await (await api.post('/api/documents', { data: { markdown: md } })).json()) as { id: string };
  const server = async () => ((await (await api.get(`/api/documents/${doc.id}`)).json()) as { markdown: string }).markdown;
  await page.goto(`/d/${doc.id}`);
  const ed = page.getByTestId('editor');
  await expect(ed).toBeVisible();

  await ed.locator('td', { hasText: '1' }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter'); // moves to the cell below (3)
  await page.keyboard.type('x');
  await page.keyboard.press('Enter'); // last row → new row
  await page.keyboard.type('new');
  await expect(ed.locator('tr')).toHaveCount(4);
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('line2');
  await expect(ed.locator('tr')).toHaveCount(4);
  await expect.poll(server).toContain('new<br />line2');
  const out = await server();
  expect(out).toContain('3x');
  // still a valid table on reload
  await page.reload();
  await expect(page.getByTestId('editor').locator('tr')).toHaveCount(4);
});
