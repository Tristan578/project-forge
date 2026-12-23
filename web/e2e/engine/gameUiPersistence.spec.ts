import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS, E2E_TIMEOUT_SHORT_MS } from '../constants';
import { SCENE_EXPORTED_EVENT } from '../../src/lib/engine/sceneExportWire';

type Store = typeof useEditorStore;

/** Save the way the toolbar does, and return the JSON it would store. */
async function save(page: Page): Promise<string> {
  return page.evaluate(({ eventName, timeout }) => new Promise<string>((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{ json: string; requestId?: string }>).detail;
      if (detail.requestId !== requestId) return;
      clearTimeout(timer);
      window.removeEventListener(eventName, listener);
      resolve(detail.json);
    };
    const timer = window.setTimeout(() => reject(new Error('The scene export timed out')), timeout);
    window.addEventListener(eventName, listener);
    (window.__EDITOR_STORE as Store).getState().saveScene(requestId);
  }), { eventName: SCENE_EXPORTED_EVENT, timeout: E2E_TIMEOUT_SHORT_MS });
}

async function load(page: Page, json: string) {
  expect(await page.evaluate((scene) =>
    (window.__EDITOR_STORE as Store).getState().loadScene(scene), json)).toBe(true);
}

async function openUiBuilder(page: Page) {
  await page.locator('.dv-tab', { hasText: 'UI Builder' }).click();
  await expect(page.getByTitle('Create new screen')).toBeVisible();
}

// #10557. The engine has its own `gameUi` field, so only the real one can show that
// it accepts what the editor writes there and that the scene still loads.
test('a HUD made in the UI builder is still there after save, reload and open @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  await openUiBuilder(page);
  page.once('dialog', (dialog) => dialog.accept('My HUD'));
  await page.getByTitle('Create new screen').click();
  await page.getByRole('button', { name: 'HUD', exact: true }).click();
  await expect(page.getByRole('button', { name: 'My HUD', exact: true })).toBeVisible();
  const saved = await save(page);
  const savedUi = JSON.parse(JSON.parse(saved).gameUi);
  expect(savedUi.screens).toMatchObject([{ name: 'My HUD', widgets: [{ name: 'score_text' }, { name: 'health_bar' }, { name: 'ammo_text' }] }]);

  // A reload drops everything the page holds in memory.
  await editor.load();
  await openUiBuilder(page);
  await page.getByRole('button', { name: 'No screen selected' }).click();
  await expect(page.getByText('No screens', { exact: true })).toBeVisible();
  await load(page, saved);
  await expect(page.getByRole('button', { name: 'My HUD 3 widgets' })).toBeVisible();
  // Exported again by the engine after the load, not echoed from the first save.
  expect(JSON.parse(JSON.parse(await save(page)).gameUi)).toEqual(savedUi);
});

// #10563. The engine reports scripts and components only for the selected object, so
// only the real one can show that Play works in a scene where nothing was selected.
test('a saved game with a script and a goal plays after a reload, with nothing selected @engine-smoke', async ({ page, editor }) => {
  const MARKER = 'reopened: onUpdate ran';
  const SCRIPT = `let frames = 0; function onUpdate() { frames += 1; if (frames <= 5) forge.log('${MARKER}'); }`;
  const playing = () => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().engineMode);
  const markers = () => page.evaluate((marker) =>
    (window.__EDITOR_STORE as Store).getState().scriptLogs.filter(({ message }) => message === marker).length, MARKER);

  const inGraph = (id: string) => page.evaluate((entityId) =>
    entityId in (window.__EDITOR_STORE as Store).getState().sceneGraph.nodes, id);

  await editor.load();
  const entityId = await page.evaluate(() => {
    const id = (window.__EDITOR_STORE as Store).getState().spawnEntity('cube', 'Scripted');
    if (!id) throw new Error('The engine did not spawn a cube');
    return id;
  });
  // The engine drops a script for an object it has not finished spawning.
  await expect.poll(() => inGraph(entityId), { timeout: E2E_TIMEOUT_INTERACTION_MS }).toBe(true);
  await page.evaluate(({ id, script }) => {
    const state = (window.__EDITOR_STORE as Store).getState();
    state.setScript(id, script, true);
    state.addGameComponent(id, {
      type: 'winCondition', winCondition: { conditionType: 'score', targetScore: 100, targetEntityId: null },
    });
  }, { id: entityId, script: SCRIPT });
  // The engine wrote both, so what is loaded below is a real scene file. It applies
  // them on its next frame, so the first save can come too early.
  let saved = '';
  await expect(async () => {
    saved = await save(page);
    expect(JSON.parse(saved).entities.find((entity: { entityId: string }) => entity.entityId === entityId)).toMatchObject({
      scriptData: { enabled: true }, gameComponents: { components: [{ type: 'winCondition' }] },
    });
  }).toPass({ timeout: E2E_TIMEOUT_INTERACTION_MS });

  // A reload drops everything the page holds in memory.
  await editor.load();
  expect(await markers()).toBe(0);
  await load(page, saved);
  await expect.poll(() => inGraph(entityId), { timeout: E2E_TIMEOUT_INTERACTION_MS }).toBe(true);
  expect(await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().primaryId)).toBeNull();

  await page.locator('button[title*="Play"], button[title*="play"]').first().click();
  await expect.poll(playing, { timeout: E2E_TIMEOUT_INTERACTION_MS }).toBe('play');
  // Two, because the first frame of a run is a full one and the rest are deltas.
  await expect.poll(markers, { timeout: E2E_TIMEOUT_INTERACTION_MS }).toBeGreaterThanOrEqual(2);
});
