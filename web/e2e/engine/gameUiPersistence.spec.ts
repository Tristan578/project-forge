import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_ELEMENT_MS, E2E_TIMEOUT_INTERACTION_MS, E2E_TIMEOUT_LOAD_MS } from '../constants';
import { save } from '../lib/saveScene';

type Store = typeof useEditorStore;

async function load(page: Page, json: string) {
  expect(await page.evaluate((scene) =>
    (window.__EDITOR_STORE as Store).getState().loadScene(scene), json)).toBe(true);
}

async function openUiBuilder(page: Page) {
  await page.locator('.dv-tab', { hasText: 'UI Builder' }).click();
  await expect(page.getByTitle('Create new screen')).toBeVisible();
}

async function openDialogueEditor(page: Page) {
  const menu = page.getByTitle('Show/hide panels');
  await menu.click();
  await page.getByRole('button', { name: 'Dialogue Editor' }).click();
  await menu.click();
  await expect(page.getByTitle('New Tree')).toBeVisible();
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

// #10562. The engine does not know the `dialogue` key, so only the real one can show that
// it accepts a scene that has it.
test('a dialogue tree is still there after save, reload and open @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  await openDialogueEditor(page);
  await page.getByTitle('New Tree').click();
  await page.getByLabel('Tree Name').fill('Gate guard');
  const saved = await save(page);
  const savedDialogue = JSON.parse(JSON.parse(saved).dialogue);
  expect(Object.values(savedDialogue.trees)).toMatchObject([{ name: 'Gate guard', nodes: [{ type: 'text' }] }]);

  // A reload drops everything the page holds in memory.
  await editor.load();
  await openDialogueEditor(page);
  await expect(page.getByRole('option', { name: 'Gate guard' })).toHaveCount(0);
  await load(page, saved);
  await expect(page.getByRole('option', { name: 'Gate guard' })).toHaveCount(1);
  // Exported again by the engine after the load, not echoed from the first save.
  expect(JSON.parse(JSON.parse(await save(page)).dialogue)).toEqual(savedDialogue);
});

async function waitForMode(page: Page, mode: string) {
  await expect.poll(() => page.evaluate(() =>
    (window.__EDITOR_STORE as Store).getState().engineMode), { timeout: E2E_TIMEOUT_LOAD_MS }).toBe(mode);
}

/** Let the engine run a few frames, which it does in the browser's own. */
async function frames(page: Page, count: number) {
  await page.evaluate((left) => new Promise<void>((resolve) => {
    const next = (n: number) => { if (n === 0) resolve(); else requestAnimationFrame(() => next(n - 1)); };
    next(left);
  }), count);
}

// #10570, #10583. The engine decides when a trigger fires and what it remembers through a
// pause. It used to forget everything, so a one-shot dialogue opened again.
test('a one-shot Dialogue Trigger opens its dialogue once, also after a pause @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  await openDialogueEditor(page);
  await page.getByTitle('New Tree').click();
  await page.getByLabel('Tree Name').fill('Gate guard');
  const [treeId] = Object.keys(JSON.parse(JSON.parse(await save(page)).dialogue).trees);

  const ids = await page.evaluate(() => {
    const state = (window.__EDITOR_STORE as Store).getState();
    // No goal, so that Play does not ask for one.
    state.setCompletionMode('sandbox');
    const player = state.spawnEntity('capsule', 'Player', [0, 1, 0]);
    const guard = state.spawnEntity('cube', 'Guard', [1, 1, 0]);
    if (!player || !guard) throw new Error('The engine did not take the spawn');
    return { player, guard };
  });
  await editor.waitForEntityCount(2);
  await page.evaluate(({ player, guard, tree }) => {
    const state = (window.__EDITOR_STORE as Store).getState();
    state.addGameComponent(player, {
      type: 'characterController',
      characterController: { speed: 5, jumpHeight: 2, gravityScale: 1, canDoubleJump: false },
    });
    state.addGameComponent(guard, {
      type: 'dialogueTrigger',
      dialogueTrigger: { treeId: tree, triggerRadius: 3, requireInteract: false, interactKey: 'interact', oneShot: true },
    });
  }, { ...ids, tree: treeId });
  await frames(page, 5);

  const close = page.getByRole('button', { name: 'Esc — Close' });
  await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().play());
  await waitForMode(page, 'play');
  await expect(close).toBeVisible();
  await close.click();
  await expect(close).toHaveCount(0);

  await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().pause());
  await waitForMode(page, 'paused');
  await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().resume());
  await waitForMode(page, 'play');
  await frames(page, 30);
  await expect(close).toHaveCount(0);

  // A new game starts over, also when it starts in the frame in which the last one stops.
  await page.evaluate(() => {
    const state = (window.__EDITOR_STORE as Store).getState();
    state.stop();
    state.play();
  });
  await expect(close).toBeVisible();
});

// #10571. One set for the whole project: the engine loads each scene, and neither its answer
// nor the list of scenes may change what the author made.
test('a HUD made in one scene is in the others, and still one after save, reload and open @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  const state = () => page.evaluate(() => {
    const { scenes, activeSceneId } = (window.__EDITOR_STORE as Store).getState();
    return { names: scenes.map(({ name }) => name), active: scenes.find(({ id }) => id === activeSceneId)?.name };
  });
  const switchTo = async (name: string) => {
    await page.evaluate((target) => {
      const store = (window.__EDITOR_STORE as Store).getState();
      return store.switchScene(store.scenes.find((scene) => scene.name === target)!.id);
    }, name);
    await expect.poll(async () => (await state()).active).toBe(name);
  };
  await openUiBuilder(page);
  page.once('dialog', (dialog) => dialog.accept('My HUD'));
  await page.getByTitle('Create new screen').click();
  await page.getByRole('button', { name: 'HUD', exact: true }).click();
  await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().createNewScene('Level 2'));
  expect((await state()).names).toEqual(['Main', 'Level 2']);

  await switchTo('Level 2');
  await page.getByRole('button', { name: /^(My HUD|No screen selected)$/ }).click();
  await page.getByRole('button', { name: /^My HUD 3 widgets/ }).click();
  await page.getByLabel('Screen Name').fill('Shared HUD');
  await switchTo('Main');
  await expect(page.getByRole('button', { name: 'Shared HUD', exact: true })).toBeVisible();

  const saved = await save(page);
  const names = (json: string) => JSON.parse(JSON.parse(json).gameUi).screens.map((screen: { name: string }) => screen.name);
  expect(names(saved)).toEqual(['Shared HUD']);
  // As on another computer: nothing but the file can bring the HUD back.
  await page.evaluate(() => localStorage.clear());
  await editor.load();
  expect(await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().scenes)).toEqual([]);
  await load(page, saved);
  await openUiBuilder(page);
  await page.getByRole('button', { name: 'No screen selected' }).click();
  await expect(page.getByRole('button', { name: /3 widgets/ })).toHaveCount(1);
  expect(names(await save(page))).toEqual(['Shared HUD']);
});
