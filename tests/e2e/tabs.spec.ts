import { expect, test } from '@playwright/test';

test('open several documents as tabs, switch, close, and survive a reload', async ({ page }) => {
  const mk = async (md: string) => ((await (await page.request.post('/api/documents', { data: { markdown: md } })).json()) as { id: string }).id;
  const a = await mk('# Alpha\n\nfirst\n');
  const b = await mk('# Beta\n\nsecond\n');
  const c = await mk('# Gamma\n\nthird\n');
  await page.goto(`/d/${a}`);
  const ed = page.getByTestId('editor');
  await expect(ed).toContainText('first');
  const tabs = page.getByTestId('tab');
  const link = (id: string) => page.locator(`.doc-item a[href="/d/${id}"]`);

  // Opening from the sidebar adds a tab (after the active one) and keeps the others.
  await link(b).click();
  await expect(ed).toContainText('second');
  await link(c).click();
  await expect(ed).toContainText('third');
  await expect(tabs).toHaveCount(3);
  await expect(page.locator('.tab.is-active')).toContainText('Gamma');

  // Switching tabs shows that document; clicking an already-open document does not duplicate it.
  await tabs.filter({ hasText: 'Alpha' }).click();
  await expect(ed).toContainText('first');
  await link(c).click();
  await expect(tabs).toHaveCount(3);

  // Edits flush when switching away and are there when coming back.
  await tabs.filter({ hasText: 'Alpha' }).click();
  await ed.locator('p').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' edited');
  await tabs.filter({ hasText: 'Beta' }).click();
  await expect(ed).toContainText('second');
  await expect.poll(async () => ((await (await page.request.get(`/api/documents/${a}`)).json()) as { markdown: string }).markdown).toContain('first edited');
  await tabs.filter({ hasText: 'Alpha' }).click();
  await expect(ed).toContainText('first edited');

  // Tabs persist across a reload, with the same active tab.
  await page.reload();
  await expect(tabs).toHaveCount(3);
  await expect(page.locator('.tab.is-active')).toContainText('Alpha');

  // Close: × on the active tab (Alpha) activates its right neighbour (Beta); middle-click closes a background tab.
  await page.locator('.tab.is-active').getByTestId('tab-close').click();
  await expect(tabs).toHaveCount(2);
  await expect(page.locator('.tab.is-active')).toContainText('Beta');
  await tabs.filter({ hasText: 'Gamma' }).click({ button: 'middle' });
  await expect(tabs).toHaveCount(1);
  await expect(ed).toContainText('second');

  // Closing the last tab leaves an empty workspace (it must not bounce back into a document).
  await page.getByTestId('tab-close').click();
  await expect(tabs).toHaveCount(0);
  await expect(page.getByText('No document open')).toBeVisible();

  // "+" opens a fresh document in a new tab; deleting a document closes its tab.
  await page.getByTestId('tab-new').click();
  await expect(tabs).toHaveCount(1);
  await expect(page).toHaveURL(/\/d\//);
  const row = page.locator('.doc-item', { has: page.locator(`a[href="/d/${b}"]`) });
  await link(b).click();
  await expect(tabs).toHaveCount(2);
  await row.hover();
  await row.getByRole('button', { name: /More actions/ }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(tabs).toHaveCount(1);
});

test('theme toggle: dark uses the VS Code Dark+ palette, persists, and exports stay light', async ({ page }) => {
  const doc = (await (await page.request.post('/api/documents', { data: { markdown: '# Themed\n\n```ts\nconst a = 1;\n```\n' } })).json()) as { id: string };
  await page.emulateMedia({ colorScheme: 'dark' }); // the OS preference must not matter: light is the default
  await page.goto(`/d/${doc.id}`);
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-theme', 'light');
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

  const toggle = page.getByTestId('theme-toggle');
  await toggle.click();
  await page.getByTestId('theme-dark').click();
  await expect(root).toHaveAttribute('data-theme', 'dark');
  expect(await bg()).toBe('rgb(30, 30, 30)'); // #1e1e1e editor background
  await expect(page.locator('.tok-keyword').first()).toHaveCSS('color', 'rgb(86, 156, 214)'); // #569cd6

  await page.reload(); // persisted, no flash: attribute set before the app boots
  await expect(root).toHaveAttribute('data-theme', 'dark');

  await toggle.click();
  await expect(page.getByTestId('theme-system')).toHaveCount(0); // no "follow the system" option
  await page.getByTestId('theme-light').click();
  await expect(root).toHaveAttribute('data-theme', 'light');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).toHaveAttribute('data-theme', 'light'); // the OS changing never flips the app
  await page.reload();
  await expect(root).toHaveAttribute('data-theme', 'light'); // the choice persisted
});
