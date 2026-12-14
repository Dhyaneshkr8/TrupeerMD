import { expect, test } from '@playwright/test';

test('table: select a row by its grip, and drag a row / column to reorder', async ({ page }) => {
  const api = page.request;
  const md = '| H1 | H2 | H3 |\n| - | - | - |\n| Easy | 151 | a |\n| Medium | 187 | b |\n| Hard | 136 | c |\n';
  const doc = (await (await api.post('/api/documents', { data: { markdown: md } })).json()) as { id: string };
  const server = async () => ((await (await api.get(`/api/documents/${doc.id}`)).json()) as { markdown: string }).markdown;
  await page.goto(`/d/${doc.id}`);
  const ed = page.getByTestId('editor');
  await expect(ed).toBeVisible();

  // Grip sits outside the table (never over the cell text).
  await ed.locator('td', { hasText: 'Medium' }).hover();
  const grip = page.locator('[data-role="row-drag-handle"]');
  await expect(grip).toBeVisible();
  const g = (await grip.boundingBox())!;
  const t = (await ed.locator('th').first().boundingBox())!;
  expect(g.x + g.width).toBeLessThanOrEqual(t.x);

  // Click selects the whole row: one outline, edges marked on the outer cells only.
  await grip.click();
  const cells = ed.locator('tr:nth-child(3) .selectedCell');
  await expect(cells).toHaveCount(3);
  await expect(cells.first()).toHaveClass(/sel-left/);
  await expect(cells.last()).toHaveClass(/sel-right/);
  await expect(cells.nth(1)).not.toHaveClass(/sel-left|sel-right/);
  await expect(cells.nth(1)).toHaveClass(/sel-top/);

  // Drag Hard above Easy (paced: Crepe throttles dragover to 20 ms).
  await ed.locator('td', { hasText: 'Hard' }).hover();
  const hb = (await page.locator('[data-role="row-drag-handle"]').boundingBox())!;
  const easy = (await ed.locator('td', { hasText: 'Easy' }).boundingBox())!;
  const y0 = hb.y + hb.height / 2;
  await page.mouse.move(hb.x + hb.width / 2, y0);
  await page.mouse.down();
  await page.mouse.move(hb.x + 20, y0, { steps: 5 });
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(easy.x + 30, y0 + ((easy.y + 4 - y0) * i) / 12);
    await page.waitForTimeout(40);
  }
  await page.waitForTimeout(150);
  await page.mouse.up();
  await expect.poll(async () => {
    const md = await server();
    return md.indexOf('Hard') < md.indexOf('Easy');
  }).toBe(true);
});
