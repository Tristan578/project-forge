import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_ELEMENT_MS, E2E_TIMEOUT_SHORT_MS } from '../constants';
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

// #10559. Only the real engine can show that it accepts what the store sends, and that
// its own save and load keep these: that code is compiled for WASM only.
test('a sprite animation and a tileset are still there after save, reload and open @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().spawnSprite({ name: 'Hero' }));
  const findHero = () => page.evaluate(() =>
    Object.values((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes).find((node) => node.name === 'Hero')?.entityId);
  await expect.poll(findHero).toBeTruthy();
  const heroId = (await findHero())!;

  await page.evaluate((id) => {
    const store = (window.__EDITOR_STORE as Store).getState();
    store.setSpriteSheet(id, {
      assetId: 'hero-sheet',
      sliceMode: { type: 'grid', columns: 4, rows: 2, tileSize: [16, 24], padding: [1, 2], offset: [3, 4] },
      frames: [{ index: 0, x: 3, y: 4, width: 16, height: 24 }],
      clips: { run: { name: 'run', frames: [4, 5], frameDurations: { type: 'uniform', duration: 0.25 }, looping: true, pingPong: false } },
    });
    store.setSpriteAnimator(id, { spriteSheetId: id, currentClip: 'run', frameIndex: 1, playing: true, speed: 1.5 });
    store.setAnimationStateMachine(id, {
      states: { standing: 'run', running: 'run' },
      transitions: [{ fromState: 'standing', toState: 'running', condition: { type: 'always' }, duration: 0 }],
      currentState: 'standing',
      parameters: { speed: { type: 'float', value: 0.5 } },
    });
    store.setTileset('dungeon-atlas', {
      assetId: 'dungeon-atlas', name: 'Dungeon', tileSize: [16, 24], gridSize: [8, 4], spacing: 1, margin: 2, tiles: [],
    });
  }, heroId);

  const animationIn = (json: string) => {
    const scene = JSON.parse(json);
    const hero = scene.entities.find((entity: { entityId: string }) => entity.entityId === heroId);
    return {
      sheet: hero?.spriteSheetData,
      animator: hero?.spriteAnimatorData,
      machine: hero?.animationStateMachineData,
      tilesets: scene.tilesets,
    };
  };
  const authored = {
    sheet: { asset_id: 'hero-sheet', slice_mode: { type: 'grid', tile_size: [16, 24] }, clips: { run: { frames: [4, 5] } } },
    animator: { current_clip: 'run', frame_index: 1, playing: true, speed: 1.5 },
    // The machine has moved on to `running` by now, and that is not saved.
    machine: { current_state: 'standing', parameters: { speed: { type: 'float', value: 0.5 } } },
    tilesets: { 'dungeon-atlas': { name: 'Dungeon', gridSize: [8, 4], spacing: 1, margin: 2 } },
  };
  await expect(async () => expect(animationIn(await save(page))).toMatchObject(authored)).toPass({ timeout: E2E_TIMEOUT_ELEMENT_MS });
  const saved = await save(page);

  // A reload drops everything the page holds in memory.
  await editor.load();
  await load(page, saved);
  await expect.poll(findHero).toBe(heroId);
  expect(await page.evaluate((id) => {
    const store = (window.__EDITOR_STORE as Store).getState();
    return [store.spriteAnimators[id]?.speed, store.tilesets['dungeon-atlas']?.name];
  }, heroId)).toEqual([1.5, 'Dungeon']);
  // Exported again by the engine after the load, not echoed from the first save.
  expect(animationIn(await save(page))).toEqual(animationIn(saved));
});
