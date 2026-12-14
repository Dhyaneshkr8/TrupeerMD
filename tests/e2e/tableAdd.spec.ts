import { expect, test } from '@playwright/test';

// The "+" between rows/columns must be clickable over its whole area. An invisible (faded) row grip
// used to sit on top of its outer half and swallow the click.
test('table "+" adds a row and a column, wherever on the button you click', async ({ page }) => {
  const md = '| c1 | c3 | c2 |\n| - | - | - |\n| a | b | c |\n| d | e | f |\n| g | h | i |\n';
  const doc = (await (await page.request.post('/api/documents', { data: { markdown: md } })).json()) as { id: string };
  await page.goto(`/d/${doc.id}`);
  const ed = page.getByTestId('editor');
  await ed.locator('td', { hasText: 'a' }).waitFor();
  const rows = () => ed.locator('.milkdown-table-block').first().locator('tr').count();
  const shown = (role: string) => page.locator(`[data-role="${role}"][data-show="true"] .add-button`);

  for (const frac of [0.1, 0.5, 0.9]) {
    const before = await rows();
    const a = (await ed.locator('td', { hasText: 'd' }).first().boundingBox())!;
    await page.mouse.move(a.x + 120, a.y + 12); // hovers the row, so its grip is the last one shown
    await page.mouse.move(a.x + 120, a.y + a.height - 3, { steps: 4 });
    await expect(shown('x-line-drag-handle')).toBeVisible();
    const bb = (await shown('x-line-drag-handle').boundingBox())!;
    const x = bb.x + bb.width * frac;
    const y = bb.y + bb.height * (frac < 0.5 ? 0.1 : 0.5); // top-left corner was the blocked spot
    await page.mouse.move(x, y, { steps: 6 });
    await page.mouse.click(x, y);
    await expect.poll(rows).toBe(before + 1);
  }

  const cols = () => ed.locator('tr').first().locator('th,td').count();
  const h = (await ed.locator('th', { hasText: 'c3' }).boundingBox())!;
  await page.mouse.move(h.x + 40, h.y + 20);
  await page.mouse.move(h.x + h.width - 2, h.y + 20, { steps: 6 });
  await expect(shown('y-line-drag-handle')).toBeVisible();
  const yb = (await shown('y-line-drag-handle').boundingBox())!;
  await page.mouse.move(yb.x + 3, yb.y + 3, { steps: 6 });
  await page.mouse.click(yb.x + 3, yb.y + 3);
  await expect.poll(cols).toBe(4);
});
