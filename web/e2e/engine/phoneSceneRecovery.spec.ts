import { test, expect } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { emptySceneFile } from '../../src/lib/scenes/sceneValidation';
import { E2E_HYDRATION_TIMEOUT_MS } from '../../src/lib/config/timeouts';
import { save } from '../lib/saveScene';
import { E2E_TIMEOUT_ENGINE_FULL_MS, E2E_TIMEOUT_LOAD_MS, E2E_TIMEOUT_TEST_MS } from '../constants';

type Store = typeof useEditorStore;
const PROJECT = 'e2e-phone-scene-recovery';

test.describe('Compact scene lockout recovery [substituted: project server] @engine-smoke', {
  annotation: [{ type: 'substitution', description: 'project server' }],
}, () => {
  test.use({ viewport: { width: 320, height: 568 }, hasTouch: true, serviceWorkers: 'block' });

  test('real engine refuses a malformed scene, Cancel retains the cube, Confirm opens a new scene', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('forge:preferred-backend', 'webgl2');
      localStorage.setItem('forge-welcomed', '1');
      localStorage.setItem('forge-mobile-dismissed', '1');
      localStorage.setItem('forge-checklist-dismissed', '1');
      localStorage.setItem('forge-cookie-consent', 'false');
    });
    const projectPath = `/api/projects/${PROJECT}`;
    // No cloud writes or live account required. Only the synthetic project GET
    // is fulfilled; all other project requests are blocked.
    await page.context().route('**/api/projects/**', route => {
      if (new URL(route.request().url()).pathname !== projectPath || route.request().method() !== 'GET') return route.abort();
      return route.fulfill({ status: 200, json: { name: 'Recovery scene', sceneData: emptySceneFile('Recovery scene') } });
    });
    const [project] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === projectPath && response.request().method() === 'GET',
        { timeout: E2E_TIMEOUT_LOAD_MS }),
      page.goto(`/editor/${PROJECT}`, { waitUntil: 'commit', timeout: E2E_TIMEOUT_TEST_MS }),
    ]);
    expect(project.status()).toBe(200);
    await page.waitForFunction(() => (window as Window & { __FORGE_ENGINE_READY?: boolean }).__FORGE_ENGINE_READY === true,
      undefined, { timeout: E2E_HYDRATION_TIMEOUT_MS });
    await page.waitForFunction(() => {
      const state = (window.__EDITOR_STORE as Store | undefined)?.getState();
      return state && state.sceneLoadCount > 0 && state.sceneName === 'Recovery scene' && state.sceneLoadError === null
        && Object.values(state.sceneGraph.nodes).every(node => node.name !== 'Player');
    }, undefined, { timeout: E2E_TIMEOUT_ENGINE_FULL_MS });
    await expect(page.locator('canvas[data-editor-region="canvas"]').first()).toBeVisible();
    const cube = await page.evaluate(() => {
      const store = (window.__EDITOR_STORE as Store).getState();
      store.setAutoSaveEnabled(false);
      return store.spawnEntity('cube', 'Unsaved recovery cube');
    });
    expect(cube).toBeTruthy();
    const containsCube = () => page.evaluate(id => Object.hasOwn((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes, id!), cube);
    await expect.poll(containsCube).toBe(true);
    await expect.poll(() => page.evaluate(() => {
      const s = (window.__EDITOR_STORE as Store).getState();
      return s.sceneModified || s.openSceneModified;
    })).toBe(true);

    // Valid JSON with an invalid typed engine field. With projectSet ignore
    // the store reaches the actual WASM load_scene decoder, which must refuse
    // this value before applying a replacement. Pin the real refusal kind.
    const malformed = JSON.stringify({ ...emptySceneFile('Invalid scene'), ambientLight: { color: [1, 1, 1], brightness: 'not a number' } });
    const refusal = await page.evaluate(json => {
      const state = (window.__EDITOR_STORE as Store).getState();
      const accepted = state.loadScene(json, { projectSet: 'ignore' });
      return { accepted, kind: state.sceneLoadRefusal()?.kind };
    }, malformed);
    expect(refusal).toEqual({ accepted: false, kind: 'engine_refused' });
    expect(await containsCube()).toBe(true);

    const notice = page.getByRole('alert').filter({ hasText: 'Saving is turned off' });
    await expect(notice).toBeVisible();
    const action = notice.getByRole('button', { name: 'New Scene' });
    await action.scrollIntoViewIfNeeded();
    const hit = (el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    };
    expect(await action.evaluate(hit)).toBe(true);
    await action.tap();
    const question = page.getByRole('alertdialog');
    const cancel = question.getByRole('button', { name: 'Cancel' });
    await expect(cancel).toBeFocused();
    expect(await cancel.evaluate(hit)).toBe(true);
    expect((await cancel.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await cancel.tap();
    await expect(question).toHaveCount(0);
    await expect(notice).toBeVisible();
    expect(await containsCube()).toBe(true);
    expect(await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().sceneLoadError)).not.toBeNull();

    const before = await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().sceneLoadCount);
    await action.tap();
    const confirm = question.getByRole('button', { name: 'Confirm' });
    await expect(confirm).toBeVisible();
    expect(await confirm.evaluate(hit)).toBe(true);
    expect((await confirm.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await confirm.tap();
    await expect(notice).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().sceneLoadCount)).toBeGreaterThan(before);
    await expect.poll(containsCube).toBe(false);
    expect(await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().sceneLoadError)).toBeNull();

    // An old confirmation cannot authorize removal of a raw-imported scene.
    // Save only the synthetic local marker, then force the real lockout again.
    const marker = await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().spawnEntity('cube', 'Incoming recovery marker'));
    expect(marker).toBeTruthy();
    const containsMarker = () => page.evaluate(id => Object.hasOwn((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes, id!), marker);
    await expect.poll(containsMarker).toBe(true);
    const incoming = await save(page);
    const outgoing = await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().spawnEntity('cube', 'Unsaved after marker save'));
    expect(outgoing).toBeTruthy();
    await expect.poll(() => page.evaluate(id => {
      const s = (window.__EDITOR_STORE as Store).getState();
      return Object.hasOwn(s.sceneGraph.nodes, id!) && (s.sceneModified || s.openSceneModified);
    }, outgoing)).toBe(true);
    expect(await page.evaluate(json => (window.__EDITOR_STORE as Store).getState().loadScene(json, { projectSet: 'ignore' }), malformed)).toBe(false);
    await expect(notice).toBeVisible();
    await action.tap();
    await expect(confirm).toBeVisible();
    const beforeImport = await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().sceneLoadCount);
    expect(await page.evaluate(json => window.__FORGE_DISPATCH?.('import_scene_json', { json }), incoming)).toBe(true);
    await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().sceneLoadCount)).toBeGreaterThan(beforeImport);
    await expect.poll(containsMarker).toBe(true);
    await expect.poll(() => page.evaluate(id => Object.hasOwn((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes, id!), outgoing)).toBe(false);
    const imported = await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().sceneLoadCount);
    await confirm.tap();
    await expect(question).toHaveCount(0);
    // Observe multiple actual engine frame opportunities after Confirm.
    await page.evaluate(async () => {
      for (let i = 0; i < 6; i++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    });
    expect(await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().sceneLoadCount)).toBe(imported);
    expect(await containsMarker()).toBe(true);
    await expect(notice).toBeVisible();
  });
});
