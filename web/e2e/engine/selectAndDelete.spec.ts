import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS } from '../constants';

type Store = typeof useEditorStore;

const soon = { timeout: E2E_TIMEOUT_INTERACTION_MS };

// #10721. It ended the engine. Which system comes first, and whether the panic is caught, is
// decided by the web build, which no native test compiles.
test('the engine goes on after an object is selected and deleted at once @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  const names = () => page.evaluate(() => Object.values((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes).map(({ name }) => name).sort());
  // The engine answers commands from its first frame on, a little after it is loaded.
  await expect.poll(async () => (await names()).length, soon).toBeGreaterThan(0);

  for (const round of [1, 2, 3]) {
    const ids = await page.evaluate((n) => ['A', 'B'].map((letter) => {
      const id = (window.__EDITOR_STORE as Store).getState().spawnEntity('cube', `${letter}${n}`, [0, 1, 0]);
      if (!id) throw new Error(`The engine did not spawn ${letter}${n}`);
      return id;
    }), round);
    await expect.poll(async () => (await names()).filter((name) => /^[AB]\d$/.test(name)), soon).toEqual([`A${round}`, `B${round}`]);

    // Both ways round, in one task and so in one frame of the engine.
    await page.evaluate(([a, b]) => {
      const { selectEntity, deleteSelectedEntities } = (window.__EDITOR_STORE as Store).getState();
      selectEntity(a, 'replace');
      deleteSelectedEntities();
      selectEntity(b, 'replace');
      deleteSelectedEntities();
      selectEntity(b, 'replace');
    }, ids);
    await expect.poll(async () => (await names()).filter((name) => /^[AB]\d$/.test(name)), soon).toEqual([]);
    await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().selectedIds.size), soon).toBe(0);
  }
});
