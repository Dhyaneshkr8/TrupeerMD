import { expect, test } from '@playwright/test';

test('rename a document from the menu, the title bar and F2', async ({ page }) => {
  const api = page.request;
  const md = '# Original heading\n\nBody text.\n';
  const doc = (await (await api.post('/api/documents', { data: { markdown: md } })).json()) as { id: string; rev: number };
  const server = async () => (await (await api.get(`/api/documents/${doc.id}`)).json()) as { title: string; markdown: string; rev: number };

  await page.goto(`/d/${doc.id}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  const row = page.locator('.doc-item', { has: page.locator(`a[href="/d/${doc.id}"]`) });
  const field = page.getByTestId('rename-field');

  // Sidebar menu → Rename.
  await row.hover();
  await row.getByRole('button', { name: /More actions/ }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await expect(field).toBeFocused();
  await page.keyboard.type('Quarterly notes');
  await page.keyboard.press('Enter');
  await expect(row).toContainText('Quarterly notes');
  await expect(page.getByTestId('topbar-title')).toHaveText('Quarterly notes');
  expect((await server()).title).toBe('Quarterly notes');

  // The markdown is untouched, and editing it later keeps the custom name.
  expect((await server()).markdown).toBe(md);
  await page.getByTestId('editor').locator('p').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' more');
  await expect.poll(async () => (await server()).markdown).toContain('Body text. more');
  expect((await server()).title).toBe('Quarterly notes');

  // Double-click the title bar; Escape cancels.
  await page.getByTestId('topbar-title').dblclick();
  await expect(field).toBeFocused();
  await page.keyboard.type('Should not stick');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('topbar-title')).toHaveText('Quarterly notes');

  // F2 renames the open document.
  await page.getByTestId('editor').locator('p').click();
  await page.keyboard.press('F2');
  await expect(field).toBeFocused();
  await page.keyboard.type('Final name');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('topbar-title')).toHaveText('Final name');
  await expect(page).toHaveTitle(/Final name/);

  // Blank resets to the first heading.
  await page.getByTestId('topbar-title').dblclick();
  await expect(field).toBeFocused();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('topbar-title')).toHaveText('Original heading');
  expect((await server()).title).toBe('Original heading');

  // Renamed documents keep the name through a reload.
  await page.getByTestId('topbar-title').dblclick();
  await expect(field).toBeFocused();
  await page.keyboard.type('Report v2');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await server()).title).toBe('Report v2');
  await page.reload();
  await expect(page.getByTestId('topbar-title')).toHaveText('Report v2');
});
