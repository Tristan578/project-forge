/**
 * A template chosen on the dashboard, in the real engine (#10150): it opens in the new project,
 * is saved with its scripts, and is there again after a reload.
 *
 * The order of things is what a stand-in cannot show: the project's own empty scene has to be in
 * the engine first, and the save has to come after the scripts.
 */
import { test, expect } from '@playwright/test';
import { E2E_TIMEOUT_ENGINE_FULL_MS, E2E_TIMEOUT_PIPELINE_LIVE_MS, E2E_TIMEOUT_TEST_MS } from '../constants';
import { FIGHTER_2D_TEMPLATE } from '../../src/data/templates/2d-fighter';

const PROJECT_ID = 'e2e-start-from-template';

interface Saved { name: string; sceneData: { entities: Array<{ entityId: string; scriptData?: { source: string } | null }> } }

test.describe('Start from a template [substituted: project server] @engine @engine-smoke', {
  annotation: [{ type: 'substitution', description: 'project server' }],
}, () => {
  test('it is in the project, saved with its scripts, and there after a reload', async ({ page }) => {
    // Two cold boots of the engine.
    test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS);
    let project: Saved | null = null;
    let saves = 0;
    await page.addInitScript(() => {
      localStorage.setItem('forge:preferred-backend', 'webgl2');
      localStorage.setItem('forge-mobile-dismissed', '1');
      localStorage.setItem('forge-checklist-dismissed', '1');
      localStorage.setItem('forge-cookie-consent', 'false');
    });
    await page.route('**/api/projects', (route) => {
      if (route.request().method() !== 'POST') return route.fulfill({ json: [] });
      project = route.request().postDataJSON() as Saved;
      return route.fulfill({ status: 201, json: { id: PROJECT_ID } });
    });
    await page.route(`**/api/projects/${PROJECT_ID}`, (route) => {
      if (route.request().method() === 'PUT') {
        project = route.request().postDataJSON() as Saved;
        saves += 1;
        return route.fulfill({ json: { success: true } });
      }
      return route.fulfill({ json: project });
    });

    await page.goto('/dev/dashboard', { waitUntil: 'commit', timeout: E2E_TIMEOUT_TEST_MS });
    await page.getByRole('button', { name: 'Other ways to start' }).click();
    const dialog = page.getByRole('dialog', { name: 'New Project' });
    await dialog.getByRole('radio', { name: '2D Fighter' }).check();
    await dialog.getByRole('textbox', { name: 'Project name' }).fill('Robot Boxing');
    await dialog.getByRole('button', { name: 'Create from template' }).click();

    await expect(page.getByText('2D Fighter is ready')).toBeVisible({ timeout: E2E_TIMEOUT_ENGINE_FULL_MS });
    await expect.poll(() => saves).toBe(1);
    const saved = project as Saved | null;
    expect(saved?.name).toBe('Robot Boxing');
    const objects = saved?.sceneData.entities ?? [];
    const ids = objects.map(({ entityId }) => entityId);
    expect(ids.length).toBeGreaterThan(5);
    expect(Object.fromEntries(objects.filter(({ scriptData }) => scriptData).map(({ entityId, scriptData }) => [entityId, scriptData?.source])))
      .toEqual(Object.fromEntries(Object.entries(FIGHTER_2D_TEMPLATE.scripts).filter(([id]) => ids.includes(id)).map(([id, { source }]) => [id, source])));

    await page.reload({ waitUntil: 'commit', timeout: E2E_TIMEOUT_TEST_MS });
    await page.waitForFunction((id) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const state = (window as any).__EDITOR_STORE?.getState();
      return state?.sceneName === 'Robot Boxing' && id in state.sceneGraph.nodes;
    }, ids[0], { timeout: E2E_TIMEOUT_ENGINE_FULL_MS });
    // From the server, and not opened as a template a second time.
    await expect(page.getByText('Opening your template...')).toHaveCount(0);
    expect(saves).toBe(1);
  });
});
