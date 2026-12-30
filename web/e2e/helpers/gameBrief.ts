/** The Game Brief panel, and a project that is saved and opened again without a server. */
import { expect, type Browser, type Locator, type Page } from '@playwright/test';
import { E2E_TIMEOUT_ENGINE_FULL_MS, E2E_TIMEOUT_TEST_MS } from '../constants';
import { emptySceneFile } from '../../src/lib/scenes/sceneValidation';

export async function openPanel(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Panels', exact: true }).click();
  await page.getByText('Toggle Panels').locator('..').getByRole('button', { name: 'Game Brief', exact: true }).click();
  await page.keyboard.press('Escape');
  const panel = page.getByTestId('game-brief-panel');
  await expect(panel).toBeVisible();
  return panel;
}

/** A project whose server is here. `prepare` gets each new page before the editor opens. */
export function storedProject(browser: Browser, prepare: (page: Page) => unknown = () => {}, brief?: unknown) {
  let stored: Record<string, unknown> = { ...emptySceneFile('Stored scene'), ...(brief !== undefined && { gameBrief: brief }) };
  let saves = 0;
  return {
    brief: () => stored.gameBrief,
    /** A session of its own: nothing of the last one is in it but what the server has. It is saved at its end. */
    session: async (work: (page: Page, panel: Locator) => Promise<void>) => {
      const context = await browser.newContext();
      const page = await context.newPage();
      await prepare(page);
      await page.addInitScript(() => {
        for (const key of ['forge-welcomed', 'forge-mobile-dismissed', 'forge-checklist-dismissed']) localStorage.setItem(key, '1');
        localStorage.setItem('forge:preferred-backend', 'webgl2');
      });
      await page.route('**/api/projects/e2e-brief', async (route) => {
        if (route.request().method() === 'PUT') {
          stored = (route.request().postDataJSON() as { sceneData: Record<string, unknown> }).sceneData;
          saves += 1;
          return route.fulfill({ json: { updatedAt: new Date().toISOString() } });
        }
        return route.fulfill({ json: { name: 'Stored', sceneData: stored } });
      });
      await page.goto('/editor/e2e-brief', { waitUntil: 'commit', timeout: E2E_TIMEOUT_TEST_MS });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await page.waitForFunction(() => (window as any).__EDITOR_STORE?.getState().sceneName === 'Stored scene', undefined, { timeout: E2E_TIMEOUT_ENGINE_FULL_MS });
      await work(page, await openPanel(page));
      const before = saves;
      await page.keyboard.press('Control+s');
      await expect.poll(() => saves, { timeout: E2E_TIMEOUT_TEST_MS }).toBeGreaterThan(before);
      await context.close();
    },
  };
}
