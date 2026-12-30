import { test, expect, waitForEditorHydration } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_NAV_MS, E2E_TIMEOUT_TEST_MS, E2E_TIMEOUT_WASM_MS } from '../constants';

/** Somebody who has not answered the cookie notice can use a dialog all the same (#10730). */
for (const width of [1280, 1024, 375]) {
  test(`@ui @dev the cookie notice makes room for an open dialog at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 });
    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>).__SKIP_ENGINE = true;
      for (const key of ['forge-welcomed', 'forge-mobile-dismissed', 'forge-checklist-dismissed']) localStorage.setItem(key, '1');
    });
    await page.goto('/dev', { waitUntil: 'commit', timeout: E2E_TIMEOUT_TEST_MS });
    await waitForEditorHydration(page);
    const notice = page.getByRole('region', { name: 'Cookie consent' });
    await expect(notice).toBeVisible({ timeout: E2E_TIMEOUT_NAV_MS });

    await page.getByRole('button', { name: 'Make me a game', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /make me a game/i });
    // The dialog's code is loaded on the first use, and `next dev` compiles it then.
    await expect(dialog).toBeVisible({ timeout: E2E_TIMEOUT_WASM_MS });
    await expect(notice).toBeHidden();
    // `trial` does everything but the click, and fails when something else would get it.
    const controls = await dialog.locator('button:enabled, a[href], textarea, input:enabled').all();
    expect(controls.length).toBeGreaterThan(2);
    for (const control of controls) await control.click({ trial: true });
    for (let i = 0; i <= controls.length; i++) {
      await page.keyboard.press('Tab');
      expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    }

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(notice).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('forge-cookie-consent'))).toBeNull();
    expect((await page.context().cookies()).filter(({ name }) => name === 'forge-cookie-consent')).toEqual([]);
    await notice.getByRole('button', { name: 'Decline', exact: true }).click();
    await expect(notice).toBeHidden();
  });
}

test('@ui @dev a drawer takes the focus when it opens, and nothing in it can be reached when it is closed', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 720 });
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__SKIP_ENGINE = true;
    for (const key of ['forge-welcomed', 'forge-mobile-dismissed', 'forge-checklist-dismissed']) localStorage.setItem(key, '1');
  });
  await page.goto('/dev', { waitUntil: 'commit', timeout: E2E_TIMEOUT_TEST_MS });
  await waitForEditorHydration(page);
  const drawer = page.locator('[role="dialog"][aria-label="Scene hierarchy panel"]');
  const hasFocus = () => drawer.evaluate((element) => element.contains(document.activeElement));
  const takesFocus = () => drawer.evaluate((element) => {
    element.querySelector<HTMLElement>('button, input')!.focus();
    return element.contains(document.activeElement);
  });
  expect(await takesFocus()).toBe(false);
  // By keyboard: the badge of `next dev` lies over this button.
  await page.getByRole('button', { name: 'Scene Hierarchy', exact: true }).press('Enter');
  await expect.poll(hasFocus).toBe(true);
  expect(await takesFocus()).toBe(true);
  await page.keyboard.press('Escape');
  await expect.poll(hasFocus).toBe(false);
  expect(await takesFocus()).toBe(false);
});
