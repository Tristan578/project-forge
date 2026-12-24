import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';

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
});
