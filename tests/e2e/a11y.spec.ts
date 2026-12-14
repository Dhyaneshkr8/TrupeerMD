import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { resetBookmarks } from './support.ts';

/**
 * Automated accessibility audit (axe-core, WCAG 2.1 A/AA rules incl. colour contrast) over the
 * app's screens in light and dark themes. Automation catches roughly a third of issues; the
 * keyboard flows below cover the rest of what can be asserted mechanically. Manual screen-reader
 * testing is still recommended (see README).
 */
const mk = async (page: Page, md: string) => ((await (await page.request.post('/api/documents', { data: { markdown: md } })).json()) as { id: string }).id;

async function scan(page: Page, label: string, include?: string) {
  let b = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']);
  // Let open/close animations finish: axe computes contrast from the (mid-fade) rendered colours.
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))));
  // Overlays (menus/dialogs) are portalled outside the landmarks and Radix inerts the rest of the
  // page on purpose, so scan the overlay itself and skip the page-level landmark rule.
  if (include) b = b.include(include).disableRules(['region']);
  const res = await b.analyze();
  const summary = res.violations.map((v) => `${v.id} [${v.impact}] ${v.help}\n   ${v.nodes.slice(0, 4).map((n) => n.target.join(' ')).join('\n   ')}`);
  expect(summary, `axe violations on ${label}`).toEqual([]);
}

async function setTheme(page: Page, theme: 'light' | 'dark') {
  await page.addInitScript((t) => localStorage.setItem('truppermd.theme', t), theme);
}

async function docWithImage(page: Page) {
  const doc = (await (await page.request.post('/api/documents', { data: { markdown: '# A11y\n\ntext\n' } })).json()) as { id: string; rev: number };
  const png = await sharp({ create: { width: 600, height: 300, channels: 3, background: '#dde6f3' } }).png().toBuffer();
  const up = (await (await page.request.post(`/api/documents/${doc.id}/images`, { multipart: { file: { name: 's.png', mimeType: 'image/png', buffer: png } } })).json()) as { id: string };
  await page.request.put(`/api/documents/${doc.id}`, { data: { markdown: `# A11y\n\nSome text with a [link](https://example.com).\n\n![A blue test image](/api/images/${up.id})\n\n- [ ] task\n- item\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n\`\`\`ts\nconst x = 1;\n\`\`\`\n`, baseRev: doc.rev } });
  return doc.id;
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`axe — ${theme}`, () => {
    test.beforeEach(async ({ page }) => {
      await resetBookmarks(page.request);
      await setTheme(page, theme);
    });

    test('document screen, sidebar tabs, menus and dialogs', async ({ page }) => {
      const id = await docWithImage(page);
      const second = await mk(page, '# Second\n\nbody\n');
      await page.goto(`/d/${id}`);
      await expect(page.getByTestId('editor')).toContainText('A11y');
      await expect(page.locator('.ink-image img').first()).toBeVisible();
      await scan(page, 'document');

      await page.getByTestId('tab-search').click();
      await page.getByTestId('search-input').fill('text');
      await expect(page.getByTestId('search-result').first()).toBeVisible();
      await scan(page, 'sidebar search');
      // Bookmarks with real content (a group and a loose bookmark), not an empty tree.
      const group = (await (await page.request.post('/api/bookmark-groups', { data: { name: 'Reading list' } })).json()) as { id: string };
      await page.request.put(`/api/documents/${id}/bookmark`, { data: { groupId: group.id } });
      await page.request.put(`/api/documents/${second}/bookmark`, { data: { groupId: null } });
      await page.reload();
      await expect(page.getByTestId('editor')).toContainText('A11y');
      await page.getByTestId('tab-bookmarks').click();
      await expect(page.getByRole('button', { name: /^Reading list 1 bookmark/ })).toBeVisible();
      await scan(page, 'sidebar bookmarks');
      await page.getByTestId('tab-files').click();

      await page.getByTestId('export-menu').click();
      await expect(page.getByTestId('download-md')).toBeVisible();
      await scan(page, 'export menu', '[role=menu]');
      await page.keyboard.press('Escape');

      await page.keyboard.press('ControlOrMeta+f');
      await expect(page.getByTestId('find-bar')).toBeVisible();
      await scan(page, 'find bar');
      await page.keyboard.press('Escape');

      await page.keyboard.press('ControlOrMeta+/');
      await expect(page.getByRole('dialog')).toBeVisible();
      await scan(page, 'shortcuts dialog', '[role=dialog]');
      await page.keyboard.press('Escape');

      // History with real rows, then the preview and the confirm dialog (not an empty list).
      await page.request.post(`/api/documents/${id}/versions`, { data: { label: 'Milestone' } });
      await page.keyboard.press('ControlOrMeta+Shift+h');
      await expect(page.locator('.side-panel')).toBeVisible();
      await expect(page.getByTestId('version-row').first()).toBeVisible();
      await scan(page, 'history panel');
      await page.getByTestId('version-row').first().click();
      await expect(page.getByTestId('version-preview')).toBeVisible();
      await scan(page, 'version preview', '[data-testid=version-preview]');
      await page.getByRole('button', { name: 'Restore this version' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await scan(page, 'restore confirm', '[role=dialog]');
    });

    test('annotator', async ({ page }) => {
      const id = await docWithImage(page);
      await page.goto(`/d/${id}`);
      await page.locator('.ink-image').first().locator('img').first().dblclick();
      await expect(page.getByTestId('ann-stage')).toBeVisible();
      await scan(page, 'annotator'); // waits for the open animation itself
    });

    test('empty workspace', async ({ page }) => {
      // A fresh load of "/" auto-opens the newest document, so present a truly empty library.
      await page.addInitScript(() => localStorage.setItem('truppermd.tabs', JSON.stringify({ ids: [], active: null })));
      await page.route('**/api/documents', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: [] }) : route.fallback()));
      await page.goto('/');
      await expect(page.getByRole('heading', { name: 'Write your first document' })).toBeVisible();
      await scan(page, 'home (empty library)');
    });
  });
}

test('keyboard: skip link, landmarks, focus visibility, tab roles', async ({ page }) => {
  const id = await docWithImage(page);
  await page.goto(`/d/${id}`);
  await expect(page.getByTestId('editor')).toContainText('A11y');
  // Landmarks: one main, a labelled navigation/aside, and a skip link that jumps to the content.
  await expect(page.locator('main')).toHaveCount(1);
  await expect(page.locator('aside[aria-label]')).toHaveCount(1);
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: /skip to (main )?content/i });
  await expect(skip).toBeFocused();
  await expect(skip).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('editor')).toBeFocused(); // the link really moves focus into the document

  // Walk the page with the real Tab key from the top: every stop must draw a visible focus indicator
  // (an outline or box-shadow, and :focus-visible must apply — keyboard focus always matches it).
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.locator('body').click({ position: { x: 1, y: 1 } });
  const stops: string[] = [];
  const bad: string[] = [];
  for (let i = 0; i < 300; i++) {
    await page.keyboard.press('Tab');
    const stop = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      if (el.isContentEditable) return { name: 'editor', ring: true, editor: true };
      const cs = getComputedStyle(el);
      const outline = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0 && cs.outlineColor !== 'rgba(0, 0, 0, 0)';
      const name = `${el.tagName.toLowerCase()}${el.getAttribute('data-testid') ? `[${el.getAttribute('data-testid')}]` : `.${el.className}`}`;
      return { name, ring: (outline || cs.boxShadow !== 'none') && el.matches(':focus-visible'), editor: false };
    });
    if (!stop) continue;
    if (stop.editor) break; // reached the document: the sidebar, tab strip and toolbar were all walked
    stops.push(stop.name);
    if (!stop.ring) bad.push(stop.name);
  }
  expect(stops.length, `walked only ${stops.join(', ')}`).toBeGreaterThanOrEqual(8);
  expect(bad, 'focusable controls without a visible focus indicator').toEqual([]);

  // Tabs expose tablist/tab/aria-selected, and the active document has aria-current in the list.
  await expect(page.getByRole('tablist', { name: 'Open documents' })).toBeVisible();
  await expect(page.getByRole('tab', { selected: true })).toHaveCount(2); // sidebar + document tab strips
  await expect(page.locator('.doc-item a[aria-current="page"]')).toHaveCount(1);
});
