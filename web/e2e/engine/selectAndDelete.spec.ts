import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS } from '../constants';

type Store = typeof useEditorStore;

const soon = { timeout: E2E_TIMEOUT_INTERACTION_MS };

// #10721. A command that reached an object in the frame of its deletion ended the engine.
// Which commands do that depends on the order of the systems in the web build, and only the
// web build has the handler that keeps the engine running, so no native test shows it.
test('the engine goes on when an object is changed and deleted at once @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  const names = () => page.evaluate(() => Object.values((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes)
    .map(({ name }) => name).filter((name) => name.startsWith('Short-lived')));
  // The engine answers commands from its first frame on, a little after it is loaded.
  await expect.poll(() => page.evaluate(() =>
    Object.keys((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes).length), soon).toBeGreaterThan(0);

  for (const round of [1, 2, 3]) {
    const name = `Short-lived ${round}`;
    const id = await page.evaluate((label) => (window.__EDITOR_STORE as Store).getState().spawnEntity('cube', label, [0, 1, 0]), name);
    if (!id) throw new Error('The engine did not spawn the object');
    await expect.poll(names, soon).toEqual([name]);

    // One task, and so one frame of the engine.
    await page.evaluate((entityId) => {
      const state = (window.__EDITOR_STORE as Store).getState();
      state.selectEntity(entityId, 'replace');
      state.togglePhysics(entityId, true);
      state.setScript(entityId, 'function onStart() {}', true);
      state.addGameComponent(entityId, {
        type: 'characterController',
        characterController: { speed: 5, jumpHeight: 2, gravityScale: 1, canDoubleJump: false },
      });
      state.setParticlePreset(entityId, 'fire');
      state.toggleParticle(entityId, true);
      state.deleteSelectedEntities();
    }, id);
    await expect.poll(names, soon).toEqual([]);
    await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().selectedIds.size), soon).toBe(0);
  }
});
