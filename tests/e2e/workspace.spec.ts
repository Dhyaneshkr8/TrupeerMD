import { expect, test, type Page } from '@playwright/test';
import { readZip } from '../../apps/server/src/domain/importer.ts';

const mk = async (page: Page, md: string) => ((await (await page.request.post('/api/documents', { data: { markdown: md } })).json()) as { id: string }).id;
const modKey = process.platform === 'darwin' ? 'Meta' : 'Control';

test('download markdown and a zip (re-importable) from the export menu', async ({ page }) => {
  const id = await mk(page, '# Download Me\n\nhello **world**\n');
  await page.goto(`/d/${id}`);
  await expect(page.getByTestId('editor')).toContainText('hello');

  await page.getByTestId('export-menu').click();
  const [md] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download-md').click()]);
  expect(md.suggestedFilename()).toBe('Download Me.md');
  const text = await (await import('node:fs/promises')).readFile((await md.path())!, 'utf8');
  expect(text).toContain('hello **world**');

  await page.getByTestId('export-menu').click();
  const [zip] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download-zip').click()]);
  expect(zip.suggestedFilename()).toBe('Download Me.zip');
  const bundle = await readZip(await (await import('node:fs/promises')).readFile((await zip.path())!));
  expect([...bundle.keys()]).toEqual(['Download Me.md']);

  // Sidebar: everything at once.
  await page.getByTestId('export-all-menu').click();
  const [all] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-all').click()]);
  expect(all.suggestedFilename()).toBe('truppermd-export.zip');
});

test('find in document: highlights, steps, Esc selects the match', async ({ page }) => {
  const id = await mk(page, '# Find\n\nThe quick brown fox. A **quick** reply; QUICK again.\n\nnothing here\n');
  await page.goto(`/d/${id}`);
  const ed = page.getByTestId('editor');
  await expect(ed).toContainText('quick');
  await ed.locator('p').first().click();
  await page.keyboard.press(`${modKey}+f`);
  const input = page.getByTestId('find-input');
  await expect(input).toBeFocused();
  await input.fill('quick');
  await expect(page.getByTestId('find-count')).toHaveText('1 of 3'); // matches across the bold boundary and case
  await expect(ed.locator('.ink-find')).toHaveCount(3);
  await expect(ed.locator('.ink-find-active')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('find-count')).toHaveText('2 of 3');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.press('Shift+Enter');
  await expect(page.getByTestId('find-count')).toHaveText('3 of 3'); // wraps
  await input.fill('zzz');
  await expect(page.getByTestId('find-count')).toHaveText('No results');
  await input.fill('quick');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('find-bar')).toBeHidden();
  await expect(ed.locator('.ink-find')).toHaveCount(0);
  // Closing with Esc leaves the first match selected in the editor.
  expect(await page.evaluate(() => window.getSelection()?.toString().toLowerCase())).toBe('quick');
});

test('search all documents, open a result with the term found', async ({ page }) => {
  const token = `zq${Date.now().toString(36)}`;
  const a = await mk(page, `# Alpha doc\n\nfirst line\nthe ${token} lives here\n`);
  await mk(page, `# Beta doc\n\nno match\n`);
  await page.goto(`/d/${await mk(page, '# Elsewhere\n\nx\n')}`);
  await page.keyboard.press(`${modKey}+Shift+f`);
  const input = page.getByTestId('search-input');
  await expect(input).toBeFocused();
  await input.fill(token.toUpperCase());
  const hits = page.getByTestId('search-result');
  await expect(hits).toHaveCount(1);
  await expect(hits.first()).toContainText('Alpha doc');
  await expect(hits.first().locator('mark')).toHaveText(token);
  await hits.first().click();
  await expect(page).toHaveURL(new RegExp(`/d/${a}`));
  await expect(page.getByTestId('find-bar')).toBeVisible();
  await expect(page.getByTestId('find-input')).toHaveValue(token.toUpperCase());
  await expect(page.getByTestId('find-count')).toHaveText('1 of 1');
});

test('tabs: drag to reorder, keyboard shortcuts, and undo history survives switching', async ({ page }) => {
  const a = await mk(page, '# Aaa\n\nalpha\n');
  const b = await mk(page, '# Bbb\n\nbravo\n');
  const c = await mk(page, '# Ccc\n\ncharlie\n');
  await page.goto(`/d/${a}`);
  const ed = page.getByTestId('editor');
  const link = (id: string) => page.locator(`.doc-item a[href="/d/${id}"]`);
  await link(b).click();
  await expect(ed).toContainText('bravo');
  await link(c).click();
  await expect(ed).toContainText('charlie');
  const tabs = page.getByTestId('tab');
  const order = () => tabs.evaluateAll((els) => els.map((e) => e.textContent?.trim()));
  expect(await order()).toEqual(['Aaa', 'Bbb', 'Ccc']);

  // Drag the first tab onto the right half of the last one.
  const src = (await tabs.nth(0).boundingBox())!;
  const dst = (await tabs.nth(2).boundingBox())!;
  await page.mouse.move(src.x + src.width / 2, src.y + src.height / 2);
  await page.mouse.down();
  await page.mouse.move(dst.x + dst.width * 0.8, dst.y + dst.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect.poll(order).toEqual(['Bbb', 'Ccc', 'Aaa']);
  // The order is persisted.
  await page.reload();
  await expect.poll(order).toEqual(['Bbb', 'Ccc', 'Aaa']);

  // Keyboard: Alt+1 → first tab, Alt+9 → last, Alt+Shift+] → next (wraps), Alt+W closes.
  await page.keyboard.press('Alt+Digit1');
  await expect(page.locator('.tab.is-active')).toContainText('Bbb');
  await page.keyboard.press('Alt+Digit9');
  await expect(page.locator('.tab.is-active')).toContainText('Aaa');
  await page.keyboard.press('Alt+Shift+BracketRight');
  await expect(page.locator('.tab.is-active')).toContainText('Bbb');
  await page.keyboard.press('Alt+Shift+BracketLeft');
  await expect(page.locator('.tab.is-active')).toContainText('Aaa');
  // Keyboard reorder of the focused tab.
  await page.locator('.tab.is-active').focus();
  await page.keyboard.press('Alt+Shift+ArrowLeft');
  await expect.poll(order).toEqual(['Bbb', 'Aaa', 'Ccc']);

  // Undo history is per tab: type in Aaa, switch away and back, undo still removes it.
  await expect(ed).toContainText('alpha');
  await ed.locator('p').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' ONE');
  await page.keyboard.type(' TWO');
  await expect(ed).toContainText('alpha ONE TWO');
  await page.keyboard.press('Alt+Digit1'); // Bbb
  await expect(ed).toContainText('bravo');
  await expect.poll(async () => ((await (await page.request.get(`/api/documents/${a}`)).json()) as { markdown: string }).markdown).toContain('alpha ONE TWO');
  await page.keyboard.press('Alt+Digit2'); // back to Aaa
  await expect(ed).toContainText('alpha ONE TWO');
  await ed.locator('p').first().click();
  await page.keyboard.press('End');
  await page.keyboard.press(`${modKey}+z`);
  await expect(ed).not.toContainText('ONE TWO');
  await expect(ed).toContainText('alpha');
  // Redo re-applies the inserted text: the restored steps work in the new editor's schema.
  await page.keyboard.press(`${modKey}+Shift+z`);
  await expect(ed).toContainText('alpha ONE TWO');

  // Alt+W closes the active tab.
  await page.keyboard.press('Alt+KeyW');
  await expect(tabs).toHaveCount(2);
});

test('sidebar: drag the edge to resize, keyboard resize, double-click reset, width persists', async ({ page }) => {
  await page.goto('/');
  const sidebar = page.locator('#sidebar');
  const handle = page.getByTestId('sidebar-resizer');
  await expect(handle).toBeVisible();
  const width = async () => Math.round((await sidebar.boundingBox())!.width);
  const start = await width();
  const box = (await handle.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 100, y, { steps: 6 });
  await page.mouse.up();
  await expect.poll(width).toBe(start + 100);
  await page.reload();
  await expect.poll(width).toBe(start + 100); // remembered
  await handle.focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(width).toBe(start + 116);
  await page.keyboard.press('End');
  await expect.poll(width).toBe(520);
  await handle.dblclick();
  await expect.poll(width).toBe(264);
  // The tabs stay reachable by name even though they only show icons.
  await expect(page.getByRole('tab', { name: 'Search' })).toBeVisible();
});
