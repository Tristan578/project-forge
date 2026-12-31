import { test, expect, type Page } from '@playwright/test';
import { E2E_TIMEOUT_ELEMENT_MS, E2E_TIMEOUT_ENGINE_FULL_MS, E2E_TIMEOUT_LOAD_MS, E2E_TIMEOUT_TEST_MS } from '../constants';
import crystalRun3dGdd from '../fixtures/gdd/crystal-run-3d.json';

/**
 * From the dashboard to the open project (#10149, #10150).
 *
 * The pages, the dialogs, the handoff, the planning and the template are the real ones. Stood in
 * for, and declared per #10158: the server (projects, account, and the AI that plans the game), and
 * the WASM engine, which this job does not build.
 */

// In WebKit, requests of a page that the app's service worker controls do not reach `page.route`.
// They went to the server of the test run, which has no account and answers 401.
test.use({ serviceWorkers: 'block' });

const PROJECT_ID = 'e2e-start-project';
const IDEA = 'a space platformer with lasers';

interface Server {
  /** Bodies of the requests that plan a game. */
  plans: Array<{ prompt: string; projectType: string }>;
  /** What the project was created and saved with. */
  created: Array<{ name: string; sceneData: { entities: unknown[] } }>;
  saved: Array<{ name: string; sceneData: { entities: unknown[] } }>;
  /** Requests that reserve tokens for a build. */
  builds: number;
  /** Every address that was asked for, and every page view. */
  addresses: string[];
}

async function serve(page: Page, tokens = 42): Promise<Server> {
  const server: Server = { plans: [], created: [], saved: [], builds: 0, addresses: [] };
  page.on('request', (request) => { server.addresses.push(decodeURIComponent(request.url())); });
  await page.addInitScript(() => {
    localStorage.setItem('forge-mobile-dismissed', '1');
    localStorage.setItem('forge-checklist-dismissed', '1');
    localStorage.setItem('forge-cookie-consent', 'false');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__SKIP_ENGINE = true;
  });
  await page.route('**/api/projects', (route) => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: [] });
    server.created.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: { id: PROJECT_ID } });
  });
  await page.route(`**/api/projects/${PROJECT_ID}`, (route) => {
    if (route.request().method() === 'PUT') {
      server.saved.push(route.request().postDataJSON());
      return route.fulfill({ json: { success: true } });
    }
    return route.fulfill({ json: server.saved.at(-1) ?? server.created[0] });
  });
  await page.route('**/api/user/profile', (route) => route.fulfill({
    json: { displayName: 'E2E', email: 'e2e@example.com', tier: 'starter', createdAt: '2026-12-01T00:00:00.000Z', activeFeatures: null, spendableTokens: tokens },
  }));
  await page.route('**/api/tokens/balance', (route) => route.fulfill({
    json: { monthlyRemaining: tokens, monthlyTotal: 50, addon: 0, total: tokens, nextRefillDate: null },
  }));
  await page.route('**/api/game/decompose', (route) => {
    server.plans.push(route.request().postDataJSON());
    return route.fulfill({ json: { gdd: crystalRun3dGdd } });
  });
  await page.route('**/api/game/pipeline', (route) => {
    server.builds += 1;
    return route.fulfill({ json: { reservationId: 'e2e-reservation' } });
  });
  return server;
}

async function openDashboard(page: Page) {
  await page.goto('/dev/dashboard', { waitUntil: 'commit', timeout: E2E_TIMEOUT_TEST_MS });
  await expect(page.getByTestId('empty-state-ai-cta')).toBeVisible({ timeout: E2E_TIMEOUT_LOAD_MS });
}

/** An engine that puts the entities of a scene into the graph, and exports what it holds. */
async function startEngine(page: Page) {
  await page.waitForFunction(() => typeof window.__FORGE_SET_DISPATCH === 'function', undefined, { timeout: E2E_TIMEOUT_ENGINE_FULL_MS });
  await page.evaluate(() => {
    interface Scene { metadata: { name: string }; entities: Array<{ entityId: string; name: string; parentId: string | null }> }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const store = (window as any).__EDITOR_STORE;
    let scene: Scene | null = null;
    window.__FORGE_SET_DISPATCH?.((command: string, payload: unknown) => {
      if (command === 'load_scene') {
        const loaded = JSON.parse((payload as { json: string }).json) as Scene;
        scene = loaded;
        requestAnimationFrame(() => {
          // The engine keeps its camera through every load (#10670).
          const camera = { entityId: 'engine-main-camera', name: 'Main Camera', parentId: null };
          const nodes = Object.fromEntries([camera, ...loaded.entities].map((entity) => [entity.entityId, { ...entity, children: [], components: [], visible: true }]));
          store.setState({ sceneName: loaded.metadata.name, sceneLoadCount: store.getState().sceneLoadCount + 1 });
          store.getState().setFullGraph({ nodes, rootIds: Object.keys(nodes) });
          window.dispatchEvent(new CustomEvent('forge:scene-loaded'));
        });
      }
      if (command === 'set_script') {
        const { entityId, source } = payload as { entityId: string; source: string };
        const target = scene?.entities.find((entity) => entity.entityId === entityId);
        if (target) Object.assign(target, { scriptData: { source } });
      }
      if (command === 'export_scene') {
        const { requestId } = payload as { requestId?: string };
        requestAnimationFrame(() => {
          window.dispatchEvent(new CustomEvent('forge:scene-exported', { detail: { json: JSON.stringify(scene), name: scene?.metadata.name, requestId } }));
        });
      }
      return { success: true };
    });
  });
}

test.describe('Start a project from the dashboard [substituted: project server] [substituted: AI generation] [substituted: WASM engine] @ui', {
  annotation: [
    { type: 'substitution', description: 'project server' },
    { type: 'substitution', description: 'AI generation' },
    { type: 'substitution', description: 'WASM engine' },
  ],
}, () => {
  test('a description opens the editor with the plan being made, and builds nothing', async ({ page }) => {
    const server = await serve(page);
    await openDashboard(page);
    await page.getByTestId('empty-state-ai-cta').click();

    const dialog = page.getByRole('dialog', { name: 'New Project' });
    await expect(dialog.getByRole('textbox', { name: 'What is your game about?' })).toBeFocused();
    await expect(dialog.getByText('costs 15. You have 42.')).toBeVisible();
    await page.keyboard.type(IDEA);
    await expect(dialog.getByRole('textbox', { name: 'Project name' })).toHaveValue('Space platformer with lasers');
    await expect(dialog.getByRole('radio', { name: 'Flat (2D)' })).toBeChecked();
    await page.keyboard.press('Control+Enter');

    const review = page.getByRole('dialog', { name: 'Make me a game' });
    await expect(review.getByRole('button', { name: 'Build it' })).toBeVisible({ timeout: E2E_TIMEOUT_ENGINE_FULL_MS });
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(`/editor/${PROJECT_ID}`);
    // A person who has never been here is not asked how they would like to start as well.
    await expect(page.getByRole('dialog', { name: 'Welcome to SpawnForge' })).toHaveCount(0);
    expect(server.plans).toEqual([{ prompt: IDEA, projectType: '2d' }]);
    expect(server.builds).toBe(0);
    expect(server.created).toMatchObject([{ name: 'Space platformer with lasers', sceneData: { metadata: { projectType: '2d' } } }]);
    expect(server.addresses.filter((address) => address.includes('lasers'))).toEqual([]);

    // The plan is gone with the page. The description is not, and is not paid for again.
    await page.reload({ waitUntil: 'commit' });
    await expect(review.getByRole('textbox', { name: 'What is your game about?' })).toHaveValue(IDEA, { timeout: E2E_TIMEOUT_ENGINE_FULL_MS });
    await expect(review.getByText('The page was reloaded')).toBeVisible();
    expect(server.plans).toHaveLength(1);
  });

  test('a template opens in the project, under its name, and is saved', async ({ page }) => {
    const server = await serve(page, 0);
    await openDashboard(page);
    await page.getByRole('button', { name: 'Other ways to start' }).click();
    const dialog = page.getByRole('dialog', { name: 'New Project' });
    await dialog.getByRole('radio', { name: '2D Fighter' }).check();
    await dialog.getByRole('textbox', { name: 'Project name' }).fill('Robot Boxing');
    await dialog.getByRole('button', { name: 'Create from template' }).click();

    await startEngine(page);
    await expect(page.getByText('2D Fighter is ready')).toBeVisible({ timeout: E2E_TIMEOUT_ELEMENT_MS });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTitle('Click to rename scene')).toContainText('Robot Boxing');
    expect(server.created[0].sceneData.entities).toEqual([]);
    await expect.poll(() => server.saved.length).toBe(1);
    expect(server.saved[0].name).toBe('Robot Boxing');
    const { entities } = server.saved[0].sceneData as { entities: Array<{ entityId: string; scriptData?: { source: string } }> };
    const { FIGHTER_2D_TEMPLATE } = await import('../../src/data/templates/2d-fighter');
    const ids = entities.map(({ entityId }) => entityId);
    expect(Object.fromEntries(entities.filter(({ scriptData }) => scriptData).map(({ entityId, scriptData }) => [entityId, scriptData?.source])))
      .toEqual(Object.fromEntries(Object.entries(FIGHTER_2D_TEMPLATE.scripts).filter(([id]) => ids.includes(id)).map(([id, { source }]) => [id, source])));
  });

  for (const viewport of [{ width: 320, height: 568 }, { width: 375, height: 667 }]) {
    test(`fits a ${viewport.width}x${viewport.height} screen, with its buttons in view`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await serve(page, 3);
      await openDashboard(page);
      await page.getByTestId('empty-state-ai-cta').click();
      const dialog = page.getByRole('dialog', { name: 'New Project' });
      for (const [way, button] of [
        ['Describe your game', 'Create and plan (15 tokens)'],
        ['Start from a template', 'Create from template'],
        ['Empty project', 'Create'],
      ]) {
        await dialog.getByRole('radio', { name: way }).check();
        for (const name of ['Cancel', button]) {
          await expect(dialog.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
        }
        const box = await dialog.boundingBox();
        expect(box?.x).toBeGreaterThanOrEqual(0);
        expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport.width);
        const overflow = await dialog.locator('[data-dialog-body]').evaluate((body) => body.scrollWidth - body.clientWidth);
        expect(overflow).toBeLessThanOrEqual(0);
      }
    });
  }
});
