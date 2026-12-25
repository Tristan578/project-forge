import { test, expect, waitForEditorHydration } from '../fixtures/editor.fixture';
import type { Page } from '@playwright/test';
import { E2E_TIMEOUT_ELEMENT_MS, E2E_TIMEOUT_NAV_MS, E2E_TIMEOUT_TEST_MS } from '../constants';

/** What jsdom cannot show of the question before unsaved work is lost (#10677, #10708): what lies on top, and the tab. */
interface Store { setState: (state: Record<string, unknown>) => void }

const setModified = (page: Page, sceneModified: boolean) => page.evaluate((value) =>
  (window as unknown as { __EDITOR_STORE: Store }).__EDITOR_STORE.setState({ sceneModified: value }), sceneModified);

test.describe('Unsaved work @ui @dev', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>).__SKIP_ENGINE = true;
      localStorage.setItem('forge-mobile-dismissed', '1');
      localStorage.setItem('forge-checklist-dismissed', '1');
      localStorage.setItem('forge-onboarding-v2', JSON.stringify({ state: { isNewUser: false }, version: 0 }));
    });
    await page.goto('/dev', { waitUntil: 'commit', timeout: E2E_TIMEOUT_TEST_MS });
    await waitForEditorHydration(page);
  });

  test('is asked about above the template gallery, and Escape answers only the question', async ({ page }) => {
    await page.getByRole('button', { name: /browse templates/i }).click({ timeout: E2E_TIMEOUT_NAV_MS });
    const gallery = page.locator('[role="dialog"][aria-labelledby="template-gallery-title"]');
    await expect(gallery).toBeVisible({ timeout: E2E_TIMEOUT_ELEMENT_MS });
    await setModified(page, true);
    const question = page.getByRole('dialog', { name: 'Save your changes first?' });
    const blank = gallery.getByRole('button', { name: /blank project/i });

    await blank.click();
    await expect(question).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(question).toBeHidden();
    await expect(gallery).toBeVisible();

    // A click fails when something lies above the button.
    await blank.click();
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(question).toBeHidden();
    await expect(gallery).toBeVisible();

    await blank.click();
    await question.getByRole('button', { name: 'Go on without saving' }).click();
    await expect(gallery).toBeHidden();
  });

  test('is asked about by the browser when the tab is reloaded, and only then', async ({ page }) => {
    const asked: string[] = [];
    page.on('dialog', (dialog) => { asked.push(dialog.type()); void dialog.accept(); });
    // Browsers ask only on a page that somebody has used.
    await page.mouse.click(5, 5);
    await setModified(page, false);
    await page.reload({ waitUntil: 'commit' });
    await waitForEditorHydration(page);
    expect(asked).toEqual([]);
    await page.mouse.click(5, 5);
    await setModified(page, true);
    await page.reload({ waitUntil: 'commit' });
    expect(asked).toEqual(['beforeunload']);
  });

  test('is asked about when Back or Forward shows another page of the app', async ({ page }) => {
    // Client side, as from the dashboard: no page is loaded, so the browser itself does not ask.
    const showPage = (address: string) => page.evaluate((to) =>
      (window as unknown as { next: { router: { push: (address: string) => void } } }).next.router.push(to), address);
    const inEditor = page.getByRole('button', { name: 'Make me a game' });
    const question = page.getByRole('dialog', { name: 'Save your changes first?' });
    const step = (steps: number) => page.evaluate((by) => { history.go(by); }, steps);
    const answer = async (name: string) => {
      await question.getByRole('button', { name }).click();
      await expect(question).toBeHidden();
    };
    await showPage('/docs');
    await expect(page).toHaveURL(/\/docs/, { timeout: E2E_TIMEOUT_TEST_MS });
    await showPage('/dev');
    await expect(inEditor).toBeVisible({ timeout: E2E_TIMEOUT_TEST_MS });
    await showPage('/docs');
    await expect(inEditor).toBeHidden({ timeout: E2E_TIMEOUT_TEST_MS });
    await step(-1);
    await expect(inEditor).toBeVisible({ timeout: E2E_TIMEOUT_TEST_MS });
    await setModified(page, true);

    for (const steps of [-1, 1, -1]) {
      await step(steps);
      await expect(question).toBeVisible();
      await expect(page).toHaveURL(/\/dev$/);
      await answer('Cancel');
      await expect(page).toHaveURL(/\/dev$/);
      await expect(inEditor).toBeVisible();
    }
    await step(-1);
    await expect(question).toBeVisible();
    await answer('Go on without saving');
    await expect(page).toHaveURL(/\/docs/);
    await expect(inEditor).toBeHidden({ timeout: E2E_TIMEOUT_TEST_MS });
    // Where the author was is still one step ahead.
    await step(1);
    await expect(page).toHaveURL(/\/dev$/);
  });
});
