import { expect, test } from '@playwright/test';
import { resetBookmarks } from './support.ts';

test('duplicate, bookmark into a new group, tree view, move, delete group', async ({ page }) => {
  await resetBookmarks(page.request);
  const api = page.request;
  const mk = async (md: string) =>
    ((await (await api.post('/api/documents', { data: { markdown: md } })).json()) as { id: string }).id;
  const a = await mk('# Alpha plan\n\nText\n');
  const b = await mk('# Beta notes\n');
  await page.goto(`/d/${a}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  const row = (id: string) => page.locator('.doc-item', { has: page.locator(`a[href="/d/${id}"]`) });

  // Duplicate
  await row(a).hover();
  await row(a)
    .getByRole('button', { name: /More actions/ })
    .click();
  await page.getByRole('menuitem', { name: 'Duplicate' }).click();
  await expect(page.locator('.doc-title', { hasText: 'Alpha plan copy' })).toBeVisible();
  await expect(page).not.toHaveURL(new RegExp(`/d/${a}$`));

  // Bookmark Alpha into a brand-new group
  await row(a).hover();
  await row(a)
    .getByRole('button', { name: /More actions/ })
    .click();
  await page.getByRole('menuitem', { name: 'Bookmark…' }).click();
  await page.getByTestId('new-group-input').fill('Projects');
  await page.getByTestId('new-group-input').press('Enter');
  await expect(page.getByRole('radio', { name: /Projects/ })).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('bookmark-save').click();

  // Bookmark Beta at the top level
  await row(b).hover();
  await row(b)
    .getByRole('button', { name: /More actions/ })
    .click();
  await page.getByRole('menuitem', { name: 'Bookmark…' }).click();
  await page.getByTestId('bookmark-save').click();

  await page.getByTestId('tab-bookmarks').click();
  const panel = page.getByTestId('bookmarks-panel');
  await expect(panel.getByRole('button', { name: /Projects 1 bookmark/ })).toBeVisible();
  await expect(panel.locator('.bm-children .doc-title', { hasText: 'Alpha plan' })).toBeVisible();
  await expect(panel.locator('.doc-title', { hasText: 'Beta notes' })).toBeVisible();

  // Collapse hides the children
  await panel.getByRole('button', { name: /^Projects / }).click();
  await expect(panel.locator('.bm-children')).toHaveCount(0);
  await panel.getByRole('button', { name: /^Projects / }).click();

  // Rename the group
  await panel.getByRole('button', { name: /More actions for group Projects/ }).click();
  await page.getByRole('menuitem', { name: 'Rename group' }).click();
  await page.getByTestId('group-rename-field').fill('Work');
  await page.keyboard.press('Enter');
  await expect(panel.getByRole('button', { name: /Work 1 bookmark/ })).toBeVisible();

  // Deleting the group keeps the bookmark at the top level
  await panel.getByRole('button', { name: /More actions for group Work/ }).click();
  await page.getByRole('menuitem', { name: 'Delete group' }).click();
  await expect(panel.locator('.bm-group')).toHaveCount(0);
  await expect(panel.locator('.doc-title', { hasText: 'Alpha plan' })).toBeVisible();

  // Survives a reload on the same tab
  await page.reload();
  await expect(page.getByTestId('bookmarks-panel').locator('.doc-title', { hasText: 'Beta notes' })).toBeVisible();
});
