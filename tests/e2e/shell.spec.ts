import { expect, test, type Page } from '@playwright/test';
import { resetBookmarks } from './support.ts';

/**
 * App shell behaviour: the narrow-screen drawer and history preview, keyboard use of tabs and
 * sidebar, bookmark groups, and version-history rows. Written against the accessible roles and
 * test ids so the checks survive visual changes.
 */
type Doc = { id: string; rev: number };
const mk = async (page: Page, md: string) => (await (await page.request.post('/api/documents', { data: { markdown: md } })).json()) as Doc;

async function docWithVersions(page: Page) {
  const doc = await mk(page, '# Versioned\n\nfirst\n');
  await page.request.post(`/api/documents/${doc.id}/versions`, { data: { label: 'First draft' } });
  await page.request.put(`/api/documents/${doc.id}`, { data: { markdown: '# Versioned\n\nfirst\n\nsecond paragraph\n', baseRev: doc.rev } });
  await page.request.post(`/api/documents/${doc.id}/versions`, { data: { label: 'Second draft' } });
  return doc.id;
}

async function openHistory(page: Page, id: string) {
  await page.goto(`/d/${id}`);
  await expect(page.getByTestId('editor')).toContainText('Versioned');
  await page.getByRole('button', { name: 'Version history' }).click();
  const panel = page.getByTestId('history-panel');
  await expect(panel).toBeVisible();
  await expect(page.getByTestId('version-row').first()).toBeVisible();
  return panel;
}

for (const [name, size] of [
  ['tablet', { width: 800, height: 800 }],
  ['phone', { width: 390, height: 800 }],
] as const) {
  test.describe(`history preview on a ${name}`, () => {
    test.use({ viewport: size });

    test('the panel steps aside so Restore / Make a copy / Back are reachable', async ({ page }) => {
      const panel = await openHistory(page, await docWithVersions(page));
      await page.getByTestId('version-row').last().click();
      const preview = page.getByTestId('version-preview');
      await expect(preview).toBeVisible();
      await expect(panel).toHaveAttribute('data-preview', 'true');
      await expect(panel).toBeHidden();
      // Keyboard users land in the preview rather than on <body>.
      await expect(preview).toBeFocused();

      for (const label of ['Restore this version', 'Make a copy', 'Back to editing']) {
        const btn = page.getByRole('button', { name: label });
        await expect(btn).toBeVisible();
        const box = (await btn.boundingBox())!;
        expect(box.x, label).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, label).toBeLessThanOrEqual(size.width + 1);
        // Nothing (e.g. the history panel) sits on top of the button.
        const top = await btn.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('.vp');
        });
        expect(top, `${label} is covered`).toBe(true);
      }

      // Escape returns to the list with the opened row focused.
      await page.keyboard.press('Escape');
      await expect(preview).toBeHidden();
      await expect(panel).toBeVisible();
      await expect(page.locator('.hp-row-main[aria-current="true"]')).toBeFocused();
    });
  });
}

test.describe('mobile drawer keyboard access', () => {
  test.use({ viewport: { width: 390, height: 800 } });

  test('focus moves in, the page behind is inert, Escape returns focus to the toggle', async ({ page }) => {
    const a = await mk(page, '# Drawer doc\n\ntext\n');
    await page.goto(`/d/${a.id}`);
    await expect(page.getByTestId('editor')).toContainText('Drawer doc');
    const toggle = page.getByTestId('sidebar-toggle');
    await toggle.click();
    await expect(page.locator('#sidebar [role="tab"][aria-selected="true"]')).toBeFocused();
    await expect(page.locator('main')).toHaveAttribute('inert', '');

    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => !!document.activeElement?.closest('main')), `Tab #${i + 1} reached the page behind the drawer`).toBe(false);
    }

    await page.keyboard.press('Escape');
    await expect(page.locator('#sidebar')).toBeHidden();
    await expect(page.locator('main')).not.toHaveAttribute('inert', '');
    await expect(toggle).toBeFocused();
  });

  test('Escape in the search box clears it first and only then closes the drawer', async ({ page }) => {
    const a = await mk(page, '# Search drawer\n\nneedle\n');
    await page.goto(`/d/${a.id}`);
    await page.getByTestId('sidebar-toggle').click();
    await page.getByTestId('tab-search').click();
    const input = page.getByTestId('search-input');
    await input.fill('needle');
    await page.keyboard.press('Escape');
    await expect(input).toHaveValue('');
    await expect(page.locator('#sidebar')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#sidebar')).toBeHidden();
  });
});

test('sidebar tabs use arrow-key roving and control a tab panel', async ({ page }) => {
  await mk(page, '# Roving\n\nx\n');
  await page.goto('/');
  const files = page.getByTestId('tab-files');
  await files.focus();
  await expect(files).toHaveAttribute('aria-controls', 'sidebar-panel');
  await expect(page.getByRole('tabpanel')).toHaveAttribute('id', 'sidebar-panel');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('tab-search')).toBeFocused();
  await expect(page.getByTestId('tab-search')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('tab-search')).toHaveAttribute('tabindex', '0');
  await expect(files).toHaveAttribute('tabindex', '-1');
  await page.keyboard.press('End');
  await expect(page.getByTestId('tab-bookmarks')).toBeFocused();
  await page.keyboard.press('Home');
  await expect(files).toBeFocused();
});

test('document tabs: Home / End / Delete from the keyboard, then "Close others"', async ({ page }) => {
  const a = await mk(page, '# Alpha\n\nfirst\n');
  const b = await mk(page, '# Beta\n\nsecond\n');
  const c = await mk(page, '# Gamma\n\nthird\n');
  await page.goto(`/d/${a.id}`);
  const ed = page.getByTestId('editor');
  await expect(ed).toContainText('first');
  await page.locator(`.doc-item a[href="/d/${b.id}"]`).click();
  await expect(ed).toContainText('second');
  await page.locator(`.doc-item a[href="/d/${c.id}"]`).click();
  await expect(ed).toContainText('third');
  const tabs = page.getByTestId('tab');
  await expect(tabs).toHaveCount(3);

  await page.locator('.tab.is-active').focus();
  await page.keyboard.press('Home');
  await expect(ed).toContainText('first');
  await expect(page.locator('.tab.is-active')).toBeFocused();
  await page.keyboard.press('End');
  await expect(ed).toContainText('third');
  await expect(page.locator('.tab.is-active')).toBeFocused();

  await page.keyboard.press('Delete');
  await expect(tabs).toHaveCount(2);
  await expect(tabs.filter({ hasText: 'Gamma' })).toHaveCount(0);
  // Focus is handed to the tab that took over, not lost with the removed one.
  await expect(page.locator('.tab.is-active')).toBeFocused();

  await tabs.first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Close others' }).click();
  await expect(tabs).toHaveCount(1);
});

test.describe('bookmarks', () => {
  test.beforeEach(async ({ page }) => resetBookmarks(page.request));

  async function groupWithDoc(page: Page) {
    const doc = await mk(page, '# Bookmarked doc\n\ntext\n');
    const group = (await (await page.request.post('/api/bookmark-groups', { data: { name: 'Projects' } })).json()) as { id: string };
    await page.request.put(`/api/documents/${doc.id}/bookmark`, { data: { groupId: group.id } });
    return { doc, group };
  }

  test('Escape cancels a group rename (nothing is saved); F2 renames from the keyboard', async ({ page }) => {
    const { doc } = await groupWithDoc(page);
    const patches: string[] = [];
    page.on('request', (r) => r.method() === 'PATCH' && r.url().includes('/api/bookmark-groups') && patches.push(r.url()));
    await page.goto(`/d/${doc.id}`);
    await page.getByTestId('tab-bookmarks').click();
    const panel = page.getByTestId('bookmarks-panel');
    await panel.getByRole('button', { name: /More actions for group Projects/ }).click();
    await page.getByRole('menuitem', { name: 'Rename group' }).click();
    const field = page.getByTestId('group-rename-field');
    await field.fill('Changed');
    await page.keyboard.press('Escape');
    await expect(field).toHaveCount(0);
    await expect(panel.getByRole('button', { name: /^Projects 1 bookmark/ })).toBeVisible();
    expect(patches).toHaveLength(0);

    await panel.getByRole('button', { name: /^Projects / }).focus();
    await page.keyboard.press('F2');
    await page.getByTestId('group-rename-field').fill('Renamed');
    await page.keyboard.press('Enter');
    await expect(panel.getByRole('button', { name: /^Renamed 1 bookmark/ })).toBeVisible();
    expect(patches).toHaveLength(1);
  });

  test('the group toggle exposes its state and a clean list structure', async ({ page }) => {
    const { doc } = await groupWithDoc(page);
    await page.goto(`/d/${doc.id}`);
    await page.getByTestId('tab-bookmarks').click();
    const toggle = page.getByRole('button', { name: /^Projects 1 bookmark/ });
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('ul.bm-list > li.bm-group > ul.bm-children')).toHaveCount(1);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('.bm-children')).toHaveCount(0);
  });

  test('"Remove bookmark" from the row menu empties the list', async ({ page }) => {
    const doc = await mk(page, '# Loose bookmark\n\ntext\n');
    await page.request.put(`/api/documents/${doc.id}/bookmark`, { data: { groupId: null } });
    await page.goto(`/d/${doc.id}`);
    await page.getByTestId('tab-bookmarks').click();
    const panel = page.getByTestId('bookmarks-panel');
    const row = panel.locator('.doc-item', { has: page.locator(`a[href="/d/${doc.id}"]`) });
    await row.getByRole('button', { name: /More actions/ }).click();
    await page.getByRole('menuitem', { name: 'Remove bookmark' }).click();
    await expect(panel.getByText('No bookmarks yet.')).toBeVisible();
  });

  test('the bookmark dialog returns focus to the row\'s "⋯" button and removes via its own button', async ({ page }) => {
    const doc = await mk(page, '# Dialog doc\n\ntext\n');
    await page.request.put(`/api/documents/${doc.id}/bookmark`, { data: { groupId: null } });
    await page.goto(`/d/${doc.id}`);
    const row = page.locator('.doc-item', { has: page.locator(`a[href="/d/${doc.id}"]`) });
    await row.getByRole('button', { name: /More actions/ }).click();
    await page.getByRole('menuitem', { name: 'Edit bookmark…' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(row.getByRole('button', { name: /More actions/ })).toBeFocused();

    await row.getByRole('button', { name: /More actions/ }).click();
    await page.getByRole('menuitem', { name: 'Edit bookmark…' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove bookmark' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
    await page.getByTestId('tab-bookmarks').click();
    await expect(page.getByText('No bookmarks yet.')).toBeVisible();
  });
});

test.describe('version history rows', () => {
  test('rows are buttons: arrows move, Enter opens, the rename button works from the keyboard and Escape cancels it', async ({ page }) => {
    const id = await docWithVersions(page);
    const panel = await openHistory(page, id);
    // The panel takes focus when it opens.
    await expect(panel).toBeFocused();

    const rows = page.getByTestId('version-row');
    await rows.first().focus();
    await page.keyboard.press('ArrowDown');
    await expect(rows.nth(1)).toBeFocused();
    await expect(rows.nth(1)).toHaveAttribute('aria-current', 'true');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('version-preview')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('version-preview')).toBeHidden();

    // Tab from a row reaches its rename button, and Enter on it starts renaming (not opening the preview).
    const patches: string[] = [];
    page.on('request', (r) => r.method() === 'PATCH' && r.url().includes('/api/versions/') && patches.push(r.url()));
    await rows.nth(1).focus();
    await expect(rows.nth(1)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(rows.nth(1).locator('xpath=..').getByRole('button', { name: /Rename version|Name this version/ })).toBeFocused();
    await page.keyboard.press('Enter');
    const input = panel.getByRole('textbox', { name: 'Version name' });
    await expect(input).toBeVisible();
    await expect(page.getByTestId('version-preview')).toBeHidden();
    await input.fill('Should not stick');
    await page.keyboard.press('Escape');
    await expect(input).toHaveCount(0);
    expect(patches).toHaveLength(0);
  });

  test('"Latest" is only shown on the unfiltered list', async ({ page }) => {
    const panel = await openHistory(page, await docWithVersions(page));
    await expect(panel.getByText('Latest')).toHaveCount(1);
    await panel.getByText('Only named versions').click();
    await expect(panel.getByText('Latest')).toHaveCount(0);
  });

  test('closing the panel returns focus to the toolbar button', async ({ page }) => {
    const id = await docWithVersions(page);
    await openHistory(page, id);
    await page.getByRole('button', { name: 'Close version history' }).click();
    await expect(page.getByTestId('history-panel')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Version history' })).toBeFocused();
  });
});

test('a network failure loading a document is not reported as "not found"', async ({ page }) => {
  const doc = await mk(page, '# Flaky\n\ntext\n');
  await page.route(`**/api/documents/${doc.id}`, (route) => (route.request().method() === 'GET' ? route.abort('failed') : route.fallback()));
  await page.goto(`/d/${doc.id}`);
  // react-query retries network errors with backoff (~7 s) before giving up.
  await expect(page.getByRole('heading', { name: 'Couldn’t load this document' })).toBeVisible({ timeout: 25_000 });
  await expect(page.getByRole('heading', { name: 'Document not found' })).toHaveCount(0);
});

test('Alt+Shift+digit is left alone (only Alt+digit switches tabs)', async ({ page }) => {
  const a = await mk(page, '# Alt A\n\nx\n');
  const b = await mk(page, '# Alt B\n\ny\n');
  await page.goto(`/d/${a.id}`);
  await page.locator(`.doc-item a[href="/d/${b.id}"]`).click();
  await expect(page.getByTestId('editor')).toContainText('y');
  const prevented = await page.evaluate(() => {
    const ev = new KeyboardEvent('keydown', { code: 'Digit1', key: '!', altKey: true, shiftKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  expect(prevented).toBe(false);
});

test('Mod+Shift+F on a wide screen focuses search without latching the drawer open', async ({ page }) => {
  await mk(page, '# Wide search\n\nx\n');
  await page.goto('/');
  await page.keyboard.press('ControlOrMeta+Shift+f');
  await expect(page.getByTestId('search-input')).toBeFocused();
  await expect(page.locator('.app')).toHaveAttribute('data-sidebar', 'closed');
  // Shrinking the window afterwards must not pop a drawer open.
  await page.setViewportSize({ width: 600, height: 800 });
  await expect(page.locator('#sidebar')).toBeHidden();
});

test('the home screen resets the window title', async ({ page }) => {
  const doc = await mk(page, '# Titled doc\n\nx\n');
  await page.goto(`/d/${doc.id}`);
  await expect(page).toHaveTitle(/Titled doc/);
  await page.evaluate(() => localStorage.setItem('truppermd.tabs', JSON.stringify({ ids: [], active: null })));
  await page.route('**/api/documents', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: [] }) : route.fallback()));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Write your first document' })).toBeVisible();
  await expect(page).toHaveTitle('trupperMD');
});
