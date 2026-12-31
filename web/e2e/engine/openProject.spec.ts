/**
 * A stored project opens in the real engine (#10659).
 *
 * The other engine specs use `/dev`, which has no stored scene. The project page
 * loads its scene before the engine is there, and sends it as soon as the engine
 * is. `init_engine` returns some frames before the engine takes commands, and a
 * scene sent in between was refused: no project could be opened.
 */
import { test, expect } from '@playwright/test';
import { E2E_TIMEOUT_ENGINE_FULL_MS, E2E_TIMEOUT_PIPELINE_LIVE_MS, E2E_TIMEOUT_TEST_MS } from '../constants';
import { emptySceneFile } from '../../src/lib/scenes/sceneValidation';
import { starterSceneFile } from '../../src/lib/scenes/starterScene';

const PROJECT_ID = 'e2e-open-project';

test.describe('Open a project [substituted: project server] @engine @engine-smoke', {
  annotation: [{ type: 'substitution', description: 'project server' }],
}, () => {
  test('the stored scene is in the engine, again after a reload', async ({ page }) => {
    // Two cold boots of the engine.
    test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS);
    await page.addInitScript(() => {
      localStorage.setItem('forge:preferred-backend', 'webgl2');
      localStorage.setItem('forge-welcomed', '1');
      localStorage.setItem('forge-mobile-dismissed', '1');
      localStorage.setItem('forge-checklist-dismissed', '1');
    });
    await page.route(`**/api/projects/${PROJECT_ID}`, async (route) => {
      if (route.request().method() !== 'GET') return route.fulfill({ status: 200, json: {} });
      await route.fulfill({ status: 200, json: { name: 'Stored', sceneData: emptySceneFile('Stored scene') } });
    });

    const expectOpen = async () => {
      // The engine starts with a scene of its own, which has a Player. The stored one has no objects.
      await page.waitForFunction(() => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const state = (window as any).__EDITOR_STORE?.getState();
        if (state?.sceneLoadError) return true;
        return state?.sceneName === 'Stored scene'
          && Object.values<{ name: string }>(state.sceneGraph.nodes).every((node) => node.name !== 'Player');
      }, undefined, { timeout: E2E_TIMEOUT_ENGINE_FULL_MS });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(await page.evaluate(() => (window as any).__EDITOR_STORE.getState().sceneLoadError)).toBeNull();
      await expect(page.getByText('This scene could not be opened')).toHaveCount(0);
    };

    await page.goto(`/editor/${PROJECT_ID}`, { waitUntil: 'commit', timeout: E2E_TIMEOUT_TEST_MS });
    await expectOpen();
    await page.reload({ waitUntil: 'commit', timeout: E2E_TIMEOUT_TEST_MS });
    await expectOpen();
  });

  // #10674. The engine refuses a scene with one wrong field as a whole.
  test('a new project has light and solid ground', async ({ page }) => {
    test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS);
    await page.addInitScript(() => {
      localStorage.setItem('forge:preferred-backend', 'webgl2');
      localStorage.setItem('forge-welcomed', '1');
    });
    await page.route(`**/api/projects/${PROJECT_ID}`, (route) =>
      route.fulfill({ status: 200, json: route.request().method() === 'GET' ? { name: 'New', sceneData: starterSceneFile('New') } : {} }));
    await page.goto(`/editor/${PROJECT_ID}`, { waitUntil: 'commit', timeout: E2E_TIMEOUT_TEST_MS });
    const tree = page.locator('[data-editor-region="hierarchy"]');
    await expect(tree.getByText('Sun', { exact: true })).toBeVisible({ timeout: E2E_TIMEOUT_ENGINE_FULL_MS });
    await tree.getByText('Ground', { exact: true }).click();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect.poll(() => page.evaluate(() => { const s = (window as any).__EDITOR_STORE.getState(); return [s.physicsEnabled, s.primaryPhysics?.bodyType]; }))
      .toEqual([true, 'fixed']);
    await expect(page.getByText('This scene could not be opened')).toHaveCount(0);
  });

  test('New Scene brings light and ground, and keeps the HUD of the project', async ({ page }) => {
    test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS);
    await page.addInitScript(() => {
      localStorage.setItem('forge:preferred-backend', 'webgl2');
      localStorage.setItem('forge-welcomed', '1');
      localStorage.setItem('forge-checklist-dismissed', '1');
    });
    const starter = starterSceneFile('Level 1');
    const sceneData = {
      ...starter,
      entities: starter.entities.map((entity) => ({ ...entity, name: `Old ${entity.name}` })),
      gameUi: JSON.stringify({ version: 1, screens: [{ id: 'hud', name: 'My HUD', widgets: [] }], globalTheme: null }),
    };
    await page.route(`**/api/projects/${PROJECT_ID}`, (route) =>
      route.fulfill({ status: 200, json: route.request().method() === 'GET' ? { name: 'New', sceneData } : {} }));
    await page.goto(`/editor/${PROJECT_ID}`, { waitUntil: 'commit', timeout: E2E_TIMEOUT_TEST_MS });
    const tree = page.locator('[data-editor-region="hierarchy"]');
    await expect(tree.getByText('Old Ground', { exact: true })).toBeVisible({ timeout: E2E_TIMEOUT_ENGINE_FULL_MS });

    await page.getByRole('button', { name: 'New scene', exact: false }).click();
    // Whether it asks first depends on what is saved, which is not the subject here.
    const replace = page.getByRole('alertdialog').getByRole('button', { name: 'Confirm' });
    await expect(async () => {
      if (await replace.isVisible()) await replace.click();
      await expect(tree.getByText('Ground', { exact: true })).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: E2E_TIMEOUT_TEST_MS });
    await expect(tree.getByText('Sun', { exact: true })).toBeVisible();
    await expect(tree.getByText('Old Ground', { exact: true })).toHaveCount(0);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await page.evaluate(() => (window as any).__EDITOR_STORE.getState().sceneName)).toBe('New Scene');

    // The HUD is where its author finds it.
    await page.locator('.dv-tab', { hasText: 'UI Builder' }).click();
    await page.getByRole('button', { name: 'No screen selected' }).click();
    await expect(page.getByRole('button', { name: /^My HUD/ })).toBeVisible();
  });
});
