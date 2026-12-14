import { expect, test } from '@playwright/test';

test('reading view is read-only for text but task checkboxes still toggle and save', async ({ page }) => {
  const api = page.request;
  const doc = (await (await api.post('/api/documents', { data: { markdown: '# Todo\n\n- [ ] first\n- [x] second\n' } })).json()) as { id: string };
  const server = async () => ((await (await api.get(`/api/documents/${doc.id}`)).json()) as { markdown: string }).markdown;

  await page.goto(`/d/${doc.id}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.getByTestId('reading-toggle').click();

  // Typing does nothing in reading view.
  await page.getByTestId('editor').getByText('first').click();
  await page.keyboard.type('zzz');
  await expect(page.getByTestId('editor')).not.toContainText('zzz');

  const boxes = page.locator('.milkdown-list-item-block .label-wrapper');
  await boxes.nth(0).click();
  await expect.poll(server).toContain('- [x] first');
  await boxes.nth(1).click();
  await expect.poll(server).toContain('- [ ] second');
  expect(await server()).not.toContain('zzz');
});
