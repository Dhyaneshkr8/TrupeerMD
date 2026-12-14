import { expect, test } from '@playwright/test';

/** Obsidian-style views: Live Preview (syntax on the active line) and Reading (read-only). */
test('edit and reading views', async ({ page }) => {
  const api = page.request;
  const md = '# Views\n\n## Second\n\nPlain **bold** text.\n';
  const doc = (await (await api.post('/api/documents', { data: { markdown: md } })).json()) as { id: string };
  const saved = async () => ((await (await api.get(`/api/documents/${doc.id}`)).json()) as { markdown: string }).markdown;

  await page.goto(`/d/${doc.id}`);
  const editor = page.getByTestId('editor');
  await expect(editor).toBeVisible();

  // Live Preview: only the line holding the caret shows its syntax.
  await editor.locator('h2').click();
  await expect(page.locator('.md-marker-heading')).toHaveText('## ');
  await editor.locator('p').click();
  await expect(page.locator('.md-marker-heading')).toHaveCount(0);
  await expect(page.locator('.md-marker-strong')).toHaveText(['**', '**']);

  // Reading view: not editable, no syntax, no source button.
  await page.getByTestId('reading-toggle').click();
  await expect(editor).toHaveAttribute('contenteditable', 'false');
  await expect(page.locator('.md-marker')).toHaveCount(0);
  await page.getByTestId('reading-toggle').click();
  await expect(editor).toHaveAttribute('contenteditable', 'true');

  // Shortcuts toggle the same views.
  await editor.locator('p').click();
  await page.keyboard.press('ControlOrMeta+Shift+E');
  await expect(editor).toHaveAttribute('contenteditable', 'false');
  await page.keyboard.press('ControlOrMeta+Shift+E');
  await expect(editor).toHaveAttribute('contenteditable', 'true');
});
