import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { save } from '../lib/saveScene';

type Store = typeof useEditorStore;

// #10629. The queue and the order of the systems exist only in the real engine.
test('objects that are made and moved at once find their places, and a loop is refused @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  // In one task, so that all of it lands in one frame of the engine.
  const [box, lid] = await page.evaluate(() => {
    const store = (window.__EDITOR_STORE as Store).getState();
    const ids = [store.spawnEntity('cube', 'Box')!, store.spawnEntity('cube', 'Lid')!];
    store.reparentEntity(ids[1], ids[0]);
    store.reparentEntity(ids[0], ids[1]);
    return ids;
  });
  const parents = () => page.evaluate((ids) => {
    const { nodes } = (window.__EDITOR_STORE as Store).getState().sceneGraph;
    return ids.map((id) => nodes[id]?.parentId);
  }, [box, lid]);
  await expect.poll(parents).toEqual([null, box]);
  await expect(page.getByText(/^Couldn't move .* in the hierarchy\. An object cannot be put into itself/)).toHaveCount(1);

  // The name is known by now.
  await page.evaluate(([outer, inner]) => (window.__EDITOR_STORE as Store).getState().reparentEntity(outer, inner), [box, lid]);
  await expect(page.getByText(/^Couldn't move "Box" in the hierarchy\./)).toHaveCount(1);
  expect(await parents()).toEqual([null, box]);

  // #10609. The stack of the WebAssembly build exists only here. 100 is `MAX_SCENE_DEPTH`.
  const scene = JSON.parse(await save(page)) as { entities: { entityId: string }[] };
  const cube = scene.entities.find(({ entityId }) => entityId === box);
  const open = (levels: number) => page.evaluate((json) => window.__FORGE_DISPATCH?.('load_scene', { json }), JSON.stringify({
    ...scene,
    entities: Array.from({ length: levels }, (_, i) => ({ ...cube, entityId: `level-${i}`, parentId: i ? `level-${i - 1}` : null })),
  }));
  const levels = () => page.evaluate(() => Object.keys((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes)
    .filter((id) => id.startsWith('level-')).length);
  await open(100);
  await expect.poll(levels).toBe(100);
  await open(101);
  const { entities } = JSON.parse(await save(page)) as typeof scene;
  expect(entities.filter(({ entityId }) => entityId.startsWith('level-'))).toHaveLength(100);
  // Replaced, and then deleted by its outermost object.
  await open(100);
  await save(page);
  await page.evaluate(() => {
    const store = (window.__EDITOR_STORE as Store).getState();
    store.setSelection(['level-0'], 'level-0', 'Level');
    store.deleteSelectedEntities();
  });
  await expect.poll(levels).toBe(0);
});
