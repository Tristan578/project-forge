import { test, expect, type Page } from '@playwright/test';
import { E2E_TIMEOUT_ENGINE_FULL_MS, E2E_TIMEOUT_TEST_MS } from '../constants';

/**
 * A project is saved and opened again in the compact layout (#10662). The page, the button and the
 * saving are the real ones.
 */
const PROJECT_ID = 'e2e-phone';
const LONG_NAME = 'The Endless Maze of the Seven Sleeping Robots';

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
        localStorage.setItem('forge-onboarding-v2', JSON.stringify({ state: { isNewUser: false, onboardingCompleted: true }, version: 0 }));
        localStorage.setItem('forge-checklist-dismissed', '1');
        localStorage.setItem('forge-cookie-consent', 'false');
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (window as any).__SKIP_ENGINE = true;
      });
      let project: { name: string; sceneData: Scene } = {
        name: LONG_NAME, sceneData: { formatVersion: 3, metadata: { name: LONG_NAME }, entities: [] },
      };
      let isAway = false;
      await page.route(`**/api/projects/${PROJECT_ID}`, (route) => {
        if (route.request().method() !== 'PUT') return route.fulfill({ json: project });
        if (isAway) return route.fulfill({ status: 503, json: {} });
        project = route.request().postDataJSON() as typeof project;
        return route.fulfill({ json: { success: true } });
      });

      await page.goto(`/editor/${PROJECT_ID}`, { waitUntil: 'commit', timeout: E2E_TIMEOUT_TEST_MS });
      expect((await startEngine(page)).entities).toEqual([]);
      const save = page.getByRole('button', { name: 'Save', exact: true });
      await expect(save).toBeInViewport({ ratio: 1 });
      const bar = ['Play', 'Stop', 'Save', 'Publish', 'Help menu'].map((name) => page.getByRole('button', { name, exact: true }));
      let end = 0;
      for (const button of bar) {
        await expect(button).toBeInViewport({ ratio: 1 });
        const box = (await button.boundingBox())!;
        // Nothing touches, although the project has a long name.
        expect(box.x).toBeGreaterThan(end);
        end = box.x + box.width;
      }
      // A finger hits it from the edge of the screen down to 44 px, once the engine's start screen is gone.
      for (const name of ['Save', 'Publish']) {
        const box = (await page.getByRole('button', { name, exact: true }).boundingBox())!;
        for (const y of [1, 43]) {
          expect(await page.evaluate(([x, at]) => document.elementsFromPoint(x, at).map((element) => element.closest('button')?.textContent), [box.x + box.width / 2, y])).toContain(name);
        }
      }

      // The server is away for a moment.
      isAway = true;
      await save.click();
      await expect(page.getByRole('button', { name: 'Save again', exact: true })).toBeInViewport({ ratio: 1 });
      await expect(bar.at(-1)!).toBeInViewport({ ratio: 1 });
      isAway = false;
      await page.getByRole('button', { name: 'Save again', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Saved', exact: true })).toBeInViewport({ ratio: 1 });

      await page.reload({ waitUntil: 'commit', timeout: E2E_TIMEOUT_TEST_MS });
      expect((await startEngine(page)).entities).toEqual([{ entityId: 'rock', name: 'Rock' }]);
    });
  }
});
