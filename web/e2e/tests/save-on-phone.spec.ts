import { test, expect, type Page } from '@playwright/test';
import { E2E_TIMEOUT_ENGINE_FULL_MS, E2E_TIMEOUT_TEST_MS } from '../constants';

/**
 * A project is saved and opened again in the compact layout (#10662). The page, the button and the
 * saving are the real ones.
 */
const PROJECT_ID = 'e2e-phone';

interface Scene { formatVersion: number; metadata: { name: string }; entities: Array<{ entityId: string; name: string }> }

/** An engine that holds one scene, in which the person has added a rock. Returns what it was given to open. */
async function startEngine(page: Page): Promise<Scene> {
  await page.waitForFunction(() => typeof window.__FORGE_SET_DISPATCH === 'function', undefined, { timeout: E2E_TIMEOUT_ENGINE_FULL_MS });
  return page.evaluate(() => new Promise<Scene>((resolve) => {
    let scene: Scene;
    window.__FORGE_SET_DISPATCH?.((command: string, payload: unknown) => {
      if (command === 'load_scene') {
        scene = JSON.parse((payload as { json: string }).json) as Scene;
        resolve(structuredClone(scene));
      }
      if (command === 'export_scene') {
        const { requestId } = payload as { requestId?: string };
        const edited = { ...scene, entities: [...scene.entities, { entityId: 'rock', name: 'Rock' }] };
        requestAnimationFrame(() => window.dispatchEvent(new CustomEvent('forge:scene-exported', {
          detail: { json: JSON.stringify(edited), name: scene.metadata.name, requestId },
        })));
      }
      return { success: true };
    });
  }));
}

test.describe('Save on a phone [substituted: engine] [substituted: server] @ui', {
  annotation: [
    { type: 'substitution', description: 'engine' },
    { type: 'substitution', description: 'server' },
  ],
}, () => {
  for (const width of [390, 320]) {
    test(`a project is saved and there again after a reload, ${width} px wide`, async ({ page }) => {
      await page.setViewportSize({ width, height: 700 });
      await page.addInitScript(() => {
        localStorage.setItem('forge-mobile-dismissed', '1');
        localStorage.setItem('forge-checklist-dismissed', '1');
        localStorage.setItem('forge-cookie-consent', 'false');
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (window as any).__SKIP_ENGINE = true;
      });
      let project: { name: string; sceneData: Scene } = {
        name: 'Maze Run', sceneData: { formatVersion: 3, metadata: { name: 'Maze Run' }, entities: [] },
      };
      await page.route(`**/api/projects/${PROJECT_ID}`, (route) => {
        if (route.request().method() !== 'PUT') return route.fulfill({ json: project });
        project = route.request().postDataJSON() as typeof project;
        return route.fulfill({ json: { success: true } });
      });

      await page.goto(`/editor/${PROJECT_ID}`, { waitUntil: 'commit', timeout: E2E_TIMEOUT_TEST_MS });
      expect((await startEngine(page)).entities).toEqual([]);
      const save = page.getByRole('button', { name: 'Save', exact: true });
      await expect(save).toBeInViewport({ ratio: 1 });
      for (const name of ['Play', 'Publish']) await expect(page.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
      await save.click();
      await expect(page.getByRole('button', { name: 'Saved', exact: true })).toBeInViewport({ ratio: 1 });

      await page.reload({ waitUntil: 'commit', timeout: E2E_TIMEOUT_TEST_MS });
      expect((await startEngine(page)).entities).toEqual([{ entityId: 'rock', name: 'Rock' }]);
    });
  }
});
