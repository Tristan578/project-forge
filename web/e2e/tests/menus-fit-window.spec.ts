import type { Locator } from '@playwright/test';
import { test, expect } from '../fixtures/editor.fixture';

/** Where the menu ends, in pixels from the top of the window. */
async function lowerEdge(menu: Locator): Promise<number> {
  const box = await menu.boundingBox();
  if (!box) throw new Error('The menu is not on the screen');
  return box.y + box.height;
}

// #10790: the Panels menu went on below the window, and its last entries could not be reached.
test.describe('Menus in a window that is 600 pixels high @ui', () => {
  test.use({ viewport: { width: 1280, height: 600 } });
  test.beforeEach(async ({ editor }) => { await editor.loadPage(); });

  test('the Panels menu ends inside the window, and its last entry can be reached with the keyboard', async ({ page }) => {
    const button = page.getByRole('button', { name: 'Panels', exact: true });
    await button.click();
    const menu = page.getByText('Toggle Panels').locator('..');
    expect(await lowerEdge(menu)).toBeLessThanOrEqual(600);
    const last = menu.getByRole('button').last();
    await expect(last).not.toBeInViewport();

    await button.focus();
    // Not by counting: a box that scrolls is a Tab stop of its own in Firefox.
    const isLast = () => last.evaluate((entry) => entry === document.activeElement);
    for (let i = await menu.getByRole('button').count() + 2; i > 0 && !await isLast(); i -= 1) await page.keyboard.press('Tab');
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport({ ratio: 1 });

    await page.setViewportSize({ width: 1280, height: 400 });
    await expect.poll(() => lowerEdge(menu)).toBeLessThanOrEqual(400);
  });

  test('on a phone, the menu for objects opens above its button and shows all of them', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.getByRole('button', { name: 'Add Entity', exact: true }).click();
    const menu = page.getByRole('menu', { name: 'Add entity' });
    const box = await menu.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(320);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(await lowerEdge(menu)).toBeLessThanOrEqual(568);
    await page.keyboard.press('End');
    await expect(menu.getByRole('menuitem').last()).toBeInViewport({ ratio: 1 });
    // Nothing lies over it, so a finger can press it.
    await menu.getByRole('menuitem').last().click({ trial: true });
  });

  test('so do the menus for objects, layouts and help', async ({ page }) => {
    for (const [name, menu] of [
      ['Add Entity', page.getByRole('menu', { name: 'Add entity' })],
      ['Layout', page.getByText('Presets', { exact: true }).locator('..')],
      ['Help menu', page.getByRole('menu')],
    ] as const) {
      await page.getByRole('button', { name, exact: true }).click();
      await expect(menu).toBeVisible();
      expect(await lowerEdge(menu), name).toBeLessThanOrEqual(600);
      await page.locator('#game-canvas').click({ position: { x: 5, y: 5 }, force: true });
      await expect(menu).toHaveCount(0);
    }
  });
});
