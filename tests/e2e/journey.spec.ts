import { expect, test, type Page } from '@playwright/test';

/**
 * The whole product in one journey, against the production build:
 * write → persist across reload → annotate a screenshot → export PDF → restore an old version.
 */

async function openDoc(page: Page, titleRe: RegExp) {
  const docs = (await (await page.request.get('/api/documents')).json()) as { id: string; title: string }[];
  const doc = docs.find((d) => titleRe.test(d.title));
  expect(doc, 'seeded sample present').toBeTruthy();
  await page.goto(`/d/${doc!.id}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  return doc!.id;
}

async function serverMarkdown(page: Page, id: string): Promise<string> {
  return ((await (await page.request.get(`/api/documents/${id}`)).json()) as { markdown: string }).markdown;
}

test('write, reload, annotate, export, restore', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  const id = await openDoc(page, /SAML/);
  const original = await serverMarkdown(page, id);

  // Opening without editing must not save or alter bytes.
  await page.waitForTimeout(2500);
  expect(await serverMarkdown(page, id)).toBe(original);

  // 1. Type at the end of the first paragraph; it autosaves.
  const firstP = page.getByTestId('editor').locator('p').first();
  await firstP.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' E2E-MARKER', { delay: 30 });
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-kind', 'saved', { timeout: 15_000 });
  await expect.poll(() => serverMarkdown(page, id)).toContain('E2E-MARKER');
  const saved = await serverMarkdown(page, id);
  // Only the edited paragraph changed.
  const changed = saved.split('\n').filter((l, i) => l !== original.split('\n')[i]);
  expect(changed).toHaveLength(1);

  // 2. Reload never loses work.
  await page.reload();
  await expect(page.getByTestId('editor')).toContainText('E2E-MARKER');

  // 3. Annotate the first screenshot: draw a rectangle and apply.
  const img = page.locator('.ink-image').first();
  await img.scrollIntoViewIfNeeded();
  await img.locator('img').first().dblclick();
  const stage = page.getByTestId('ann-stage');
  await expect(stage).toBeVisible();
  await page.locator('[data-tool="rect"]').click();
  const box = (await stage.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5, { steps: 8 });
  await page.mouse.up();
  await page.getByTestId('ann-apply').click();
  await expect(stage).toBeHidden();
  const imageId = /\/api\/images\/([0-9a-f-]{36})/.exec(await serverMarkdown(page, id))![1]!;
  const image = (await (await page.request.get(`/api/images/${imageId}`)).json()) as {
    rev: number;
    edits: { annotations: { type: string }[] };
  };
  expect(image.edits.annotations.map((a) => a.type)).toEqual(['rect']);
  // Reopen: the annotation is still an editable object, not pixels.
  await img.locator('img').first().dblclick();
  await expect(page.getByTestId('ann-stage')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('ann-stage')).toBeHidden();

  // 4. Export asynchronously; editing stays available while it runs.
  await page.getByTestId('export-pdf').click();
  await firstP.click();
  await page.keyboard.press('End');
  await page.keyboard.type('!', { delay: 30 });
  // Clicking back into the document dismissed the tray; reopen it.
  if (!(await page.getByTestId('export-tray').isVisible())) await page.getByRole('button', { name: /^Exports/ }).click();
  const item = page.getByTestId('export-item').first();
  await expect(item).toHaveAttribute('data-state', 'succeeded', { timeout: 60_000 });
  const href = await page.getByTestId('export-download').first().getAttribute('href');
  const pdf = await page.request.get(href!);
  expect(pdf.headers()['content-type']).toContain('application/pdf');
  expect((await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-');

  // 5. Restore the imported version: text and screenshot edits both go back.
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-kind', 'saved', { timeout: 15_000 });
  await page.getByRole('button', { name: 'Version history' }).click();
  const panel = page.getByTestId('history-panel');
  await expect(panel).toBeVisible();
  const rows = panel.getByTestId('version-row');
  await expect(rows.first()).toBeVisible();
  await rows.last().focus();
  await page.keyboard.press('Enter'); // rows are real buttons: Enter opens the preview
  await expect(page.getByTestId('version-preview')).toBeVisible();
  await page.getByRole('button', { name: 'Restore this version' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Restore', exact: true }).click();
  await expect.poll(() => serverMarkdown(page, id)).toBe(original);
  await expect(page.getByTestId('editor')).not.toContainText('E2E-MARKER');
  const restored = (await (await page.request.get(`/api/images/${imageId}`)).json()) as {
    edits: { annotations: unknown[] };
  };
  expect(restored.edits.annotations).toHaveLength(0);

  expect(errors).toEqual([]);
});
