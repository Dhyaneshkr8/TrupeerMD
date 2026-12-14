import { expect, test } from '@playwright/test';

test('add a link to selected text; Cmd/Ctrl+click opens it; unsafe links never open', async ({ page, context }) => {
  const doc = (await (await page.request.post('/api/documents', { data: { markdown: 'Visit our docs today.\n\n[evil](javascript:alert(1))\n\n[bare](example.org/x)\n' } })).json()) as { id: string };
  const server = async () => ((await (await page.request.get(`/api/documents/${doc.id}`)).json()) as { markdown: string }).markdown;
  // Never really navigate anywhere: answer popups with a stub page and record the URL requested.
  const opened: string[] = [];
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (!url.startsWith('http://localhost') && !url.startsWith('http://127.0.0.1')) {
      opened.push(url);
      return route.fulfill({ status: 200, contentType: 'text/html', body: 'ok' });
    }
    return route.continue();
  });
  await page.goto(`/d/${doc.id}`);
  const ed = page.getByTestId('editor');
  await expect(ed).toBeVisible();

  // Select "docs" and link it with Cmd/Ctrl+K.
  const p = ed.locator('p').first();
  await p.dblclick({ position: { x: 85, y: 10 } }); // selects the word "docs"
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe('docs');
  await page.keyboard.press('ControlOrMeta+k');
  const input = page.locator('.milkdown-link-edit input');
  await expect(input).toBeVisible();
  await input.fill('https://example.com/docs');
  await page.keyboard.press('Enter');
  await expect.poll(server).toContain('[docs](https://example.com/docs)');

  const link = ed.locator('a', { hasText: 'docs' });
  // Plain click edits (places the caret): nothing opens.
  await link.click();
  await page.waitForTimeout(300);
  expect(opened).toEqual([]);

  // Cmd/Ctrl+click opens it in a new tab.
  const popup = page.waitForEvent('popup');
  await link.click({ modifiers: ['ControlOrMeta'] });
  const tab = await popup;
  await tab.waitForLoadState();
  expect(tab.url()).toBe('https://example.com/docs');
  await tab.close();

  // javascript: never opens, even with the modifier.
  const evil = ed.locator('a', { hasText: 'evil' });
  await evil.click({ modifiers: ['ControlOrMeta'] });
  await page.waitForTimeout(300);
  expect(page.context().pages().length).toBe(1);

  // A bare domain gets https://.
  const bare = page.waitForEvent('popup');
  await ed.locator('a', { hasText: 'bare' }).click({ modifiers: ['ControlOrMeta'] });
  const bareTab = await bare;
  await bareTab.waitForLoadState();
  expect(bareTab.url()).toBe('https://example.org/x');
  await bareTab.close();

  // Reading view: a plain click opens.
  await page.getByTestId('reading-toggle').click();
  const reading = page.waitForEvent('popup');
  await ed.locator('a', { hasText: 'docs' }).click();
  const readTab = await reading;
  await readTab.waitForLoadState();
  expect(readTab.url()).toBe('https://example.com/docs');
});
