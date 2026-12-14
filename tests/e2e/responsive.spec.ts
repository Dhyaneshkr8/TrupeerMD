import { expect, test, type Page } from '@playwright/test';

const mk = async (page: Page, md: string) => ((await (await page.request.post('/api/documents', { data: { markdown: md } })).json()) as { id: string }).id;
const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test.describe('narrow window (phone)', () => {
  test.use({ viewport: { width: 390, height: 800 } });

  test('document list is a drawer; the page never scrolls sideways; core actions stay reachable', async ({ page }) => {
    const a = await mk(page, '# Phone doc\n\n' + 'A long line of text that must wrap inside the narrow sheet without causing sideways scrolling. '.repeat(4) + '\n\n| a | b | c |\n| - | - | - |\n| 1 | 2 | 3 |\n');
    const b = await mk(page, '# Other doc\n\nsecond\n');
    await page.goto(`/d/${a}`);
    await expect(page.getByTestId('editor')).toContainText('Phone doc');
    expect(await overflowX(page)).toBeLessThanOrEqual(0);

    // The drawer is closed (and not focusable) until the menu button opens it.
    const sidebar = page.locator('#sidebar');
    await expect(sidebar).toBeHidden();
    const toggle = page.getByTestId('sidebar-toggle');
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(sidebar).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(async () => (await sidebar.boundingBox())!.x).toBeGreaterThanOrEqual(0); // slide-in finished
    expect((await sidebar.boundingBox())!.width).toBeLessThanOrEqual(390);

    // Escape closes it; picking a document closes it and opens that document.
    await page.keyboard.press('Escape');
    await expect(sidebar).toBeHidden();
    await toggle.click();
    await page.locator(`.doc-item a[href="/d/${b}"]`).click();
    await expect(sidebar).toBeHidden();
    await expect(page.getByTestId('editor')).toContainText('second');

    // Top bar fits and export still works from the compact button.
    const bar = (await page.locator('.topbar').boundingBox())!;
    expect(bar.width).toBeLessThanOrEqual(390);
    await expect(page.getByTestId('export-pdf')).toBeVisible();
    expect(await overflowX(page)).toBeLessThanOrEqual(0);

    // The scrim also closes the drawer.
    await toggle.click();
    await page.getByLabel('Close document list').click({ position: { x: 360, y: 400 } });
    await expect(sidebar).toBeHidden();
  });
});

test.describe('tablet width', () => {
  test.use({ viewport: { width: 800, height: 900 } });
  test('still a drawer, history overlays instead of squeezing the page', async ({ page }) => {
    const a = await mk(page, '# Tablet\n\nbody\n');
    await page.goto(`/d/${a}`);
    await expect(page.getByTestId('editor')).toContainText('body');
    await expect(page.locator('#sidebar')).toBeHidden();
    await page.keyboard.press('ControlOrMeta+Shift+h');
    const panel = page.locator('.side-panel');
    await expect(panel).toBeVisible();
    const main = (await page.locator('main.main').boundingBox())!;
    expect(main.width).toBeGreaterThanOrEqual(790); // the page keeps its full width under the overlay
    expect(await overflowX(page)).toBeLessThanOrEqual(0);
  });
});

test('wide window: no drawer button, sidebar always visible', async ({ page }) => {
  const a = await mk(page, '# Wide\n\nx\n');
  await page.goto(`/d/${a}`);
  await expect(page.locator('#sidebar')).toBeVisible();
  await expect(page.getByTestId('sidebar-toggle')).toBeHidden();
});
