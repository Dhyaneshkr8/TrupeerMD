import { expect, test } from '@playwright/test';

/**
 * Regression for the "double cursor on headings" report (Home, then Enter). Two carets can only
 * come from a second, fake cursor element (virtual cursor / gap cursor) drawn next to the native
 * one, so assert none exists at any step and that exactly one collapsed selection is active.
 */
test('Home then Enter on headings never shows a second cursor', async ({ page }) => {
  const md = '# Heading one\n\n## Heading two\n\n### Heading three\n\nParagraph\n';
  const id = ((await (await page.request.post('/api/documents', { data: { markdown: md } })).json()) as { id: string }).id;
  await page.goto(`/d/${id}`);
  const ed = page.getByTestId('editor');
  await expect(ed).toContainText('Heading three');

  const fakeCarets = () =>
    page.evaluate(
      () => document.querySelectorAll('.prosemirror-virtual-cursor, .ProseMirror-gapcursor, [class*="virtual-cursor"]').length,
    );
  const nativeCarets = () => page.evaluate(() => (window.getSelection()?.rangeCount ?? 0) + 0);

  for (const level of ['h1', 'h2', 'h3']) {
    const h = ed.locator(level).first();
    await h.click();
    await page.keyboard.press('End');
    await page.keyboard.press('Home');
    expect(await fakeCarets()).toBe(0);
    expect(await nativeCarets()).toBe(1);
    await page.keyboard.press('Enter');
    expect(await fakeCarets()).toBe(0);
    // The caret moved to the heading text that was pushed down, and the selection is collapsed.
    const state = await page.evaluate(() => {
      const s = window.getSelection()!;
      return { collapsed: s.isCollapsed, inHeading: !!s.anchorNode?.parentElement?.closest('h1,h2,h3') };
    });
    expect(state.collapsed).toBe(true);
    expect(state.inHeading).toBe(true);
    await page.keyboard.press('Control+z'); // keep the document as it was for the next heading
  }
  // The caret element count is also stable while typing at the start of a heading.
  await ed.locator('h2').first().click();
  await page.keyboard.press('Home');
  await page.keyboard.type('X');
  expect(await fakeCarets()).toBe(0);
});
