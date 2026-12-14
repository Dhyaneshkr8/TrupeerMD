import { expect, test } from '@playwright/test';
import { loadPdf, pageText, rasterize } from '../pdf/pdfLint.ts';

/**
 * The PDF is rendered server-side from a snapshot with its own print stylesheet, so the app's
 * theme must have no effect. This exports from a page that is really in dark mode and inspects
 * the PDF's pixels: white paper, dark text.
 */
test('exporting while the app is in dark mode still produces a light PDF', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('truppermd.theme', 'dark'));
  const md = '# Dark Mode Export\n\nBody text that must print dark on white.\n\n> quote\n\n```ts\nconst answer = 42;\n```\n';
  const id = ((await (await page.request.post('/api/documents', { data: { markdown: md } })).json()) as { id: string }).id;
  await page.goto(`/d/${id}`);
  await expect(page.getByTestId('editor')).toContainText('Dark Mode Export');
  // The UI really is dark.
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const bg = await page.evaluate(() => getComputedStyle(document.querySelector('.sheet')!).backgroundColor);
  const lum = (rgb: string) => {
    const [r, g, b] = rgb.match(/\d+/g)!.map(Number) as [number, number, number];
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  };
  expect(lum(bg)).toBeLessThan(0.3);

  await page.getByTestId('export-pdf').click();
  await expect
    .poll(async () => {
      const jobs = (await (await page.request.get(`/api/documents/${id}/exports`)).json()) as { status: string; downloadUrl: string | null }[];
      return jobs[0]?.status;
    }, { timeout: 60_000 })
    .toBe('succeeded');
  const jobs = (await (await page.request.get(`/api/documents/${id}/exports`)).json()) as { downloadUrl: string }[];
  const pdf = Buffer.from(await (await page.request.get(jobs[0]!.downloadUrl)).body());

  const doc = await loadPdf(pdf);
  const first = await doc.getPage(1);
  expect(await pageText(first)).toContain('Body text that must print dark on white.');
  const { data, width, height } = await rasterize(first, 1);
  let sum = 0;
  let dark = 0;
  for (let i = 0; i < data.length; i += 4) {
    const l = (data[i]! * 0.299 + data[i + 1]! * 0.587 + data[i + 2]! * 0.114) / 255;
    sum += l;
    if (l < 0.35) dark++;
  }
  const mean = sum / (width * height);
  expect(mean).toBeGreaterThan(0.9); // a white page…
  expect(dark).toBeGreaterThan(200); // …with real dark ink on it
  // Corners are paper white.
  for (const [x, y] of [[3, 3], [width - 4, 3], [3, height - 4], [width - 4, height - 4]] as const) {
    const i = (y * width + x) * 4;
    expect([data[i], data[i + 1], data[i + 2]]).toEqual([255, 255, 255]);
  }
});
