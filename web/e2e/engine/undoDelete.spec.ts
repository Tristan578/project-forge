import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS } from '../constants';
import { save } from '../lib/saveScene';

type Store = typeof useEditorStore;
interface SavedEntity { entityId: string; parentId: string | null; transform: { position: number[] } }

/** Parent and position of each of `ids`, as the engine would save them. */
async function placed(page: Page, ids: string[]) {
  const { entities } = JSON.parse(await save(page)) as { entities: SavedEntity[] };
  return ids.map((id) => {
    const entity = entities.find(({ entityId }) => entityId === id);
    return entity && { parentId: entity.parentId ?? null, position: entity.transform.position };
  });
}

/** Parent and children of each of `ids`, as the hierarchy panel shows them. */
const graph = (page: Page, ids: string[]) => page.evaluate((wanted) => {
  const { nodes } = (window.__EDITOR_STORE as Store).getState().sceneGraph;
  return wanted.map((id) => (Object.hasOwn(nodes, id) ? { parentId: nodes[id].parentId, children: nodes[id].children } : null));
}, ids);

// #10579. Native tests cannot run the bridge, so only this shows that the real delete
// records the whole tree and that the editor sees it come back.
test('undo of a delete brings back an object with its children, and redo removes them @engine-smoke', async ({ page, editor }) => {
  const soon = { timeout: E2E_TIMEOUT_INTERACTION_MS };
  const act = (name: 'undo' | 'redo') => page.evaluate((action) => (window.__EDITOR_STORE as Store).getState()[action](), name);

  await editor.load();
  const ids = await page.evaluate(() => {
    const { spawnEntity } = (window.__EDITOR_STORE as Store).getState();
    return (['Table', 'Lamp', 'Bulb'] as const).map((name, i) => {
      const id = spawnEntity('cube', name, [i + 1, 2, 3]);
      if (!id) throw new Error(`The engine did not spawn ${name}`);
      return id;
    });
  });
  const [table, lamp, bulb] = ids;
  await expect.poll(async () => (await graph(page, ids)).every(Boolean), soon).toBe(true);
  await page.evaluate(([parent, child, grandchild]) => {
    const { reparentEntity } = (window.__EDITOR_STORE as Store).getState();
    reparentEntity(child, parent);
    reparentEntity(grandchild, child);
  }, ids);
  const whole = [
    { parentId: null, children: [lamp] },
    { parentId: table, children: [bulb] },
    { parentId: lamp, children: [] },
  ];
  await expect.poll(() => graph(page, ids), soon).toEqual(whole);
  const before = await placed(page, ids);
  expect(before.map((entity) => entity?.position)).toEqual([[1, 2, 3], [2, 2, 3], [3, 2, 3]]);

  await page.evaluate((id) => {
    const { setSelection, deleteSelectedEntities } = (window.__EDITOR_STORE as Store).getState();
    setSelection([id], id, 'Table');
    deleteSelectedEntities();
  }, table);
  await expect.poll(() => graph(page, ids), soon).toEqual([null, null, null]);

  await act('undo');
  await expect.poll(() => graph(page, ids), soon).toEqual(whole);
  expect(await placed(page, ids)).toEqual(before);

  await act('redo');
  await expect.poll(() => graph(page, ids), soon).toEqual([null, null, null]);

  await act('undo');
  await expect.poll(() => graph(page, ids), soon).toEqual(whole);
  expect(await placed(page, ids)).toEqual(before);
});
