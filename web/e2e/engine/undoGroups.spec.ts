import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS } from '../constants';
import { save } from '../lib/saveScene';

type Store = typeof useEditorStore;
interface SavedEntity { entityId: string; physicsEnabled?: boolean; physicsData?: { friction: number; bodyType: string }; gameComponents?: unknown }

const soon = { timeout: E2E_TIMEOUT_INTERACTION_MS };

// #10680. The commands of a group are applied by many systems of the bridge, which no native
// test compiles: a part that one of them records after the end would need an Undo of its own.
test('an object made in five steps is undone and redone as one @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  await expect.poll(() => page.evaluate(() =>
    Object.keys((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes).length), soon).toBeGreaterThan(0);

  const id = await page.evaluate(() => {
    const { asOneUndoStep, spawnEntity } = (window.__EDITOR_STORE as Store).getState();
    return new Promise<string>((resolve, reject) => {
      void asOneUndoStep('Add a player', async () => {
        const player = spawnEntity('capsule', 'Hero', [0, 3, 0]);
        if (!player) { reject(new Error('The engine did not spawn Hero')); return; }
        const there = () => Object.hasOwn((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes, player);
        while (!there()) await new Promise((next) => { setTimeout(next, 50); });
        const state = (window.__EDITOR_STORE as Store).getState();
        state.updateTransform(player, 'scale', [2, 2, 2]);
        state.togglePhysics(player, true);
        (window as unknown as { __FORGE_DISPATCH: (command: string, payload: unknown) => void })
          .__FORGE_DISPATCH('update_physics', { entityId: player, friction: 0.125 });
        state.addGameComponent(player, {
          type: 'characterController',
          characterController: { speed: 5, jumpHeight: 2, gravityScale: 1, canDoubleJump: false },
        });
        resolve(player);
      });
    });
  });

  const hero = async () => {
    const { entities } = JSON.parse(await save(page)) as { entities: SavedEntity[] };
    const found = entities.find(({ entityId }) => entityId === id);
    return found && {
      on: found.physicsEnabled, friction: found.physicsData?.friction, body: found.physicsData?.bodyType, player: Boolean(found.gameComponents),
    };
  };
  const whole = { on: true, friction: 0.125, body: 'dynamic', player: true };
  const history = () => page.evaluate(() => {
    const { canUndo, canRedo, undoDescription } = (window.__EDITOR_STORE as Store).getState();
    return { canUndo, canRedo, undoDescription };
  });
  await expect.poll(hero, soon).toEqual(whole);
  await expect.poll(history, soon).toEqual({ canUndo: true, canRedo: false, undoDescription: 'Add a player' });

  await page.evaluate(() => { (window.__EDITOR_STORE as Store).getState().undo(); });
  await expect.poll(hero, soon).toBeUndefined();
  await expect.poll(history, soon).toEqual({ canUndo: false, canRedo: true, undoDescription: null });

  await page.evaluate(() => { (window.__EDITOR_STORE as Store).getState().redo(); });
  await expect.poll(hero, soon).toEqual(whole);

  // As the assistant's tools do it: everything at once, without waiting for the engine.
  const crates = await page.evaluate(() => {
    const { asOneUndoStep, spawnEntity, updateTransform, togglePhysics } = (window.__EDITOR_STORE as Store).getState();
    return asOneUndoStep('Create level', () => ['Left', 'Right'].map((name, i) => {
      const crate = spawnEntity('cube', name);
      if (!crate) throw new Error(`The engine did not spawn ${name}`);
      updateTransform(crate, 'position', [i * 4 - 2, 1, 0]);
      togglePhysics(crate, true);
      return crate;
    }));
  });
  const there = () => page.evaluate((ids) => {
    const { nodes } = (window.__EDITOR_STORE as Store).getState().sceneGraph;
    return ids.filter((crate) => Object.hasOwn(nodes, crate)).length;
  }, crates);
  await expect.poll(there, soon).toBe(2);
  await expect.poll(async () => (await history()).undoDescription, soon).toBe('Create level');
  await page.evaluate(() => { (window.__EDITOR_STORE as Store).getState().undo(); });
  await expect.poll(there, soon).toBe(0);
  await expect.poll(async () => (await history()).undoDescription, soon).toBe('Add a player');

  // The assistant replaces the whole scene: the end of the old one and all of the new one in one frame.
  const boxes = await page.evaluate(() => {
    const { asOneUndoStep, newScene, spawnEntity, updateAmbientLight } = (window.__EDITOR_STORE as Store).getState();
    return asOneUndoStep('Create scene', () => {
      if (!newScene()) throw new Error('The engine did not clear the scene');
      updateAmbientLight({ color: [1, 1, 1], brightness: 1234 });
      return ['One', 'Two', 'Three'].map((name) => {
        const box = spawnEntity('cube', name);
        if (!box) throw new Error(`The engine did not spawn ${name}`);
        return box;
      });
    });
  });
  const present = () => page.evaluate((ids) => {
    const { nodes } = (window.__EDITOR_STORE as Store).getState().sceneGraph;
    return ids.filter((box) => Object.hasOwn(nodes, box)).length;
  }, boxes);
  await expect.poll(present, soon).toBe(3);
  await expect.poll(async () => (JSON.parse(await save(page)) as { ambientLight: { brightness: number } }).ambientLight.brightness, soon).toBe(1234);
  await expect.poll(async () => (await history()).undoDescription, soon).toBe('Create scene');
  await page.evaluate(() => { (window.__EDITOR_STORE as Store).getState().undo(); });
  await expect.poll(present, soon).toBe(0);
  await expect.poll(async () => (await history()).canUndo, soon).toBe(false);

  // #10844. The settings of the scene, in the engine and in the panels that it reports to.
  const look = async () => {
    const saved = JSON.parse(await save(page)) as {
      environment: { fogEnabled: boolean; skyboxPreset: string | null }; ambientLight: { brightness: number };
      postProcessing: { bloom: { enabled: boolean } }; inputBindings: { preset: string | null };
    };
    const engine = {
      fog: saved.environment.fogEnabled, sky: saved.environment.skyboxPreset, light: saved.ambientLight.brightness,
      bloom: saved.postProcessing.bloom.enabled, controls: saved.inputBindings.preset,
    };
    const panel = await page.evaluate(() => {
      const { environment, ambientLight, postProcessing, inputPreset } = (window.__EDITOR_STORE as Store).getState();
      return {
        fog: environment.fogEnabled, sky: environment.skyboxPreset, light: ambientLight.brightness,
        bloom: postProcessing.bloom.enabled, controls: inputPreset,
      };
    });
    return { engine, panel };
  };
  const undo = () => page.evaluate(() => { (window.__EDITOR_STORE as Store).getState().undo(); });
  const before = await look();
  await page.evaluate(() => {
    const store = (window.__EDITOR_STORE as Store).getState();
    return store.asOneUndoStep('Apply style', () => {
      store.setSkybox('night');
      store.updateEnvironment({ fogEnabled: true });
      store.updateAmbientLight({ brightness: 77 });
      store.updateBloom({ enabled: true });
      store.setInputPreset('racing');
    });
  });
  const night = { fog: true, sky: 'night', light: 77, bloom: true, controls: 'racing' };
  await expect.poll(look, soon).toEqual({ engine: night, panel: night });
  await expect.poll(async () => (await history()).undoDescription, soon).toBe('Apply style');
  await undo();
  await expect.poll(look, soon).toEqual(before);
  await page.evaluate(() => { (window.__EDITOR_STORE as Store).getState().redo(); });
  await expect.poll(look, soon).toEqual({ engine: night, panel: night });

  // One drag of a slider is one step.
  await page.evaluate(async () => {
    const { holdSceneSettings, updateAmbientLight } = (window.__EDITOR_STORE as Store).getState();
    holdSceneSettings(true);
    for (const brightness of [100, 200, 300]) {
      updateAmbientLight({ brightness });
      await new Promise((next) => { requestAnimationFrame(() => requestAnimationFrame(next)); });
    }
    holdSceneSettings(false);
  });
  await expect.poll(async () => (await history()).undoDescription, soon).toBe('Ambient Light Change');
  await undo();
  await expect.poll(look, soon).toEqual({ engine: night, panel: night });

  // The assistant clears the scene and builds a new one: the old one comes back, with its look.
  const old = await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().spawnEntity('cube', 'Old'));
  const objects = (names: (string | undefined)[]) => page.evaluate((ids) => {
    const { nodes } = (window.__EDITOR_STORE as Store).getState().sceneGraph;
    return ids.map((entity) => entity !== undefined && Object.hasOwn(nodes, entity));
  }, names);
  await expect.poll(() => objects([old]), soon).toEqual([true]);
  const fresh = await page.evaluate(() => {
    const { asOneUndoStep, clearScene, spawnEntity } = (window.__EDITOR_STORE as Store).getState();
    return asOneUndoStep('Create scene', () => {
      if (!clearScene()) throw new Error('The engine did not clear the scene');
      return spawnEntity('cube', 'New');
    });
  });
  await expect.poll(() => objects([old, fresh]), soon).toEqual([false, true]);
  await expect.poll(async () => (await look()).engine, soon).toMatchObject({ fog: false, sky: null, light: 300, bloom: false });
  await undo();
  await expect.poll(() => objects([old, fresh]), soon).toEqual([true, false]);
  await expect.poll(look, soon).toEqual({ engine: night, panel: night });
});
