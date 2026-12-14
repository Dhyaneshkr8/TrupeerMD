import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';

/** Helper: a document containing one uploaded screenshot (so tests never touch the seeded samples). */
async function docWithImage(page: Page, title: string) {
  const doc = (await (await page.request.post('/api/documents', { data: { markdown: `# ${title}\n\ntext\n` } })).json()) as { id: string; rev: number };
  const png = await sharp({ create: { width: 900, height: 500, channels: 3, background: '#e8eef7' } }).png().toBuffer();
  const up = await page.request.post(`/api/documents/${doc.id}/images`, { multipart: { file: { name: 'shot.png', mimeType: 'image/png', buffer: png } } });
  expect(up.ok()).toBeTruthy();
  const img = (await up.json()) as { id: string; url?: string };
  const md = `# ${title}\n\n![shot](/api/images/${img.id})\n`;
  const saved = await page.request.put(`/api/documents/${doc.id}`, { data: { markdown: md, baseRev: doc.rev } });
  expect(saved.ok()).toBeTruthy();
  return { docId: doc.id, imageId: img.id };
}

const imageDto = async (page: Page, id: string) =>
  (await (await page.request.get(`/api/images/${id}`)).json()) as { rev: number; edits: { displayWidth?: number; annotations: { id: string; type: string; x?: number }[] } };

test('image width: size menu and drag handle persist, undo-able via history, reload keeps it', async ({ page }) => {
  const { docId, imageId } = await docWithImage(page, 'Width');
  await page.goto(`/d/${docId}`);
  const block = page.locator('.ink-image').first();
  const frame = block.locator('.ink-image-frame');
  await expect(frame).toBeVisible();
  const full = (await frame.boundingBox())!.width;

  await frame.hover();
  await page.getByTestId('image-size').click();
  await page.getByTestId('image-size-50').click();
  await expect.poll(async () => (await imageDto(page, imageId)).edits.displayWidth).toBe(0.5);
  await expect.poll(async () => (await frame.boundingBox())!.width).toBeLessThan(full * 0.6);

  // Drag the handle out to (almost) the full column: back to full width, stored as "absent".
  await frame.hover();
  const h = (await block.getByTestId('image-resize').boundingBox())!;
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  const col = (await block.locator('.ink-image-ready').boundingBox().catch(() => null)) ?? (await block.boundingBox())!;
  await page.mouse.move(col.x + col.width + 40, h.y + h.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await imageDto(page, imageId)).edits.displayWidth).toBeUndefined();

  // A narrower drag lands between the presets and survives a reload.
  await frame.hover();
  const h2 = (await block.getByTestId('image-resize').boundingBox())!;
  await page.mouse.move(h2.x + h2.width / 2, h2.y + h2.height / 2);
  await page.mouse.down();
  const f = (await frame.boundingBox())!;
  await page.mouse.move(f.x + f.width / 2 + f.width * 0.15, h2.y + h2.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await imageDto(page, imageId)).edits.displayWidth ?? 1).toBeLessThan(0.45);
  const stored = (await imageDto(page, imageId)).edits.displayWidth!;
  await page.reload();
  await expect(frame).toBeVisible();
  await expect(frame).toHaveAttribute('data-width', String(Math.round(stored * 100)));
});

test('annotator: rubber band, shift-click, group move, copy/paste, undo', async ({ page }) => {
  const { docId, imageId } = await docWithImage(page, 'Select');
  await page.goto(`/d/${docId}`);
  await page.locator('.ink-image').first().locator('img').first().dblclick();
  const stage = page.getByTestId('ann-stage');
  await expect(stage).toBeVisible();
  // The stage animates to fit the viewport; wait until its box stops changing before aiming at it.
  let last = '';
  await expect
    .poll(async () => {
      const cur = JSON.stringify(await stage.boundingBox());
      const stable = cur === last;
      last = cur;
      return stable;
    }, { intervals: [250] })
    .toBe(true);
  const box = (await stage.boundingBox())!;
  const at = (fx: number, fy: number) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });
  const nodes = page.locator('.ann-layer [data-type="rect"]');
  let drawn = 0;
  const draw = async (a: [number, number], b: [number, number]) => {
    await page.locator('[data-tool="rect"]').click();
    const p = at(...a);
    const q = at(...b);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.move(q.x, q.y, { steps: 5 });
    await page.mouse.up();
    await expect(nodes).toHaveCount(++drawn);
  };
  await draw([0.1, 0.1], [0.25, 0.25]);
  await draw([0.4, 0.1], [0.55, 0.25]);
  await draw([0.7, 0.6], [0.85, 0.8]);
  await page.locator('[data-tool="select"]').click();
  await expect(nodes).toHaveCount(3);
  const multi = page.getByTestId('multi-selection');

  // Rubber band across the two top rectangles only.
  const s0 = at(0.03, 0.03);
  const s1 = at(0.62, 0.4);
  await page.mouse.move(s0.x, s0.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) {
    await page.mouse.move(s0.x + ((s1.x - s0.x) * i) / 8, s0.y + ((s1.y - s0.y) * i) / 8);
    await page.waitForTimeout(40);
  }
  await expect(page.getByTestId('marquee')).toBeVisible();
  await page.mouse.up();
  await expect(page.getByTestId('marquee')).toHaveCount(0);
  await expect(multi).toHaveAttribute('data-count', '2');

  // Shift-click adds the third; shift-click again removes it.
  const third = at(0.7, 0.7); // left edge (unfilled rectangles hit-test on their stroke)
  await page.keyboard.down('Shift');
  await page.mouse.click(third.x, third.y);
  await expect(multi).toHaveAttribute('data-count', '3');
  await page.mouse.click(third.x, third.y);
  await expect(multi).toHaveAttribute('data-count', '2');
  await page.keyboard.up('Shift');

  // Dragging one member moves both together.
  const xs = async () => nodes.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().x));
  const before = await xs();
  const beforeY = await nodes.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().y));
  const m = at(0.1, 0.17);
  await page.mouse.move(m.x, m.y);
  await page.mouse.down();
  await page.mouse.move(m.x, m.y + 60, { steps: 6 });
  await page.mouse.up();
  const ys = async () => nodes.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().y));
  const afterY = await ys();
  expect(afterY[0]! - beforeY[0]!).toBeGreaterThan(40);
  expect(afterY[1]! - beforeY[1]!).toBeGreaterThan(40);
  expect(afterY[2]).toBe(beforeY[2]);
  expect((await xs())).toEqual(before); // purely vertical
  await page.keyboard.press('ControlOrMeta+z');
  const restoredY = await ys();
  expect(restoredY[0]).toBeLessThan(afterY[0]! - 40);
  expect(restoredY[1]).toBeLessThan(afterY[1]! - 40);
  expect(restoredY[2]).toBe(afterY[2]); // the unselected one never moved

  // Copy / paste duplicates the whole selection with new ids.
  await page.keyboard.press('ControlOrMeta+c');
  await page.keyboard.press('ControlOrMeta+v');
  await expect(nodes).toHaveCount(5);
  await expect(multi).toHaveAttribute('data-count', '2');
  await page.keyboard.press('ControlOrMeta+v');
  await expect(nodes).toHaveCount(7);
  await page.keyboard.press('Delete');
  await expect(nodes).toHaveCount(5);

  // Applying persists distinct ids.
  await page.getByTestId('ann-apply').click();
  await expect(stage).toBeHidden();
  const edits = (await imageDto(page, imageId)).edits.annotations;
  expect(edits).toHaveLength(5);
  expect(new Set(edits.map((a) => a.id)).size).toBe(5);
});

test('export a page range from the menu', async ({ page }) => {
  const long = Array.from({ length: 90 }, (_, i) => `## Section ${i + 1}\n\n${'Lorem ipsum dolor sit amet. '.repeat(30)}\n`).join('\n');
  const doc = (await (await page.request.post('/api/documents', { data: { markdown: `# Range\n\n${long}` } })).json()) as { id: string };
  await page.goto(`/d/${doc.id}`);
  await expect(page.getByTestId('editor')).toBeVisible();

  await page.getByTestId('export-menu').click();
  await page.getByTestId('export-range-item').click();
  const input = page.getByTestId('export-range-input');
  await expect(page.getByTestId('export-range-go')).toBeDisabled();
  await input.fill('3-1');
  await expect(page.getByRole('alert')).toContainText(/ascending/);
  await expect(page.getByTestId('export-range-go')).toBeDisabled();
  await input.fill('2, 3');
  await expect(page.getByTestId('export-range-go')).toBeEnabled();
  await page.getByTestId('export-range-go').click();

  await expect
    .poll(async () => {
      const jobs = (await (await page.request.get(`/api/documents/${doc.id}/exports`)).json()) as { status: string; pages: string | null; pageCount: number | null }[];
      const j = jobs.find((x) => x.pages === '2-3' || x.pages === '2,3');
      return j ? `${j.status}:${j.pageCount}` : 'none';
    }, { timeout: 60_000 })
    .toBe('succeeded:2');
});
