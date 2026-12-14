import { expect, test } from '@playwright/test';

// The ⠿ drag handle used to trail the pointer: hover lookups were throttled to 200 ms and the handle
// then glided for another 200 ms. Sweep the pointer continuously, stop, and the handle must already
// be at the final block (the old behaviour needed up to ~200 ms after the pointer stopped).
test('block handle keeps up with a moving pointer', async ({ page }) => {
  let md = '';
  for (let i = 0; i < 12; i++) md += `## Section ${i}\n\nParagraph of section ${i}.\n\n`;
  const doc = (await (await page.request.post('/api/documents', { data: { markdown: md } })).json()) as { id: string };
  await page.goto(`/d/${doc.id}`);
  const ed = page.getByTestId('editor');
  await ed.locator('h2').first().waitFor();
  const ps = ed.locator('p');
  const from = (await ps.nth(0).boundingBox())!;
  const to = (await ps.nth(5).boundingBox())!;
  const x = from.x + 40;
  const y0 = from.y + from.height / 2;
  const y1 = to.y + to.height / 2;

  for (let round = 0; round < 3; round++) {
    await page.mouse.move(x, y0);
    await page.waitForTimeout(300);
    for (let i = 1; i <= 24; i++) {
      await page.mouse.move(x, y0 + ((y1 - y0) * i) / 24);
      await page.waitForTimeout(12);
    }
    await expect
      .poll(
        async () => {
          const h = await page.locator('.milkdown-block-handle').boundingBox();
          return h ? Math.abs(h.y + h.height / 2 - y1) : 9999;
        },
        { timeout: 90, intervals: [10, 10, 10, 20, 20] },
      )
      .toBeLessThan(to.height + 12);
  }
});
