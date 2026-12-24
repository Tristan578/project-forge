import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS } from '../constants';
import { save } from '../lib/saveScene';

type Store = typeof useEditorStore;
interface SavedEntity {
  entityId: string;
  name: string;
  parentId: string | null;
  transform: { position: number[] };
  proceduralMeshData?: { positions: number[][] };
  csgMeshData?: { positions: number[][] };
}

const soon = { timeout: E2E_TIMEOUT_INTERACTION_MS };

/** What the engine would save, by name. */
async function saved(page: Page): Promise<Record<string, SavedEntity>> {
  const { entities } = JSON.parse(await save(page)) as { entities: SavedEntity[] };
  return Object.fromEntries(entities.map((entity) => [entity.name, entity]));
}

/** The parent of every object by name, as the hierarchy panel shows it. */
const parents = (page: Page) => page.evaluate(() => {
  const { nodes } = (window.__EDITOR_STORE as Store).getState().sceneGraph;
  return Object.fromEntries(Object.values(nodes).map(({ name, parentId }) => [name, parentId ? nodes[parentId].name : null]));
});

const range = (points: number[][], axis: number) => {
  const values = points.map((point) => point[axis]);
  return [Math.min(...values), Math.max(...values)];
};

// #10607. The systems that merge and cut are in the bridge, which no native test compiles.
for (const merge of ['combine', 'union'] as const) {
  test(`${merge} moves the children of its sources to the result, and undo puts everything back @engine-smoke`, async ({ page, editor }) => {
    const act = (name: 'undo' | 'redo') => page.evaluate((action) => (window.__EDITOR_STORE as Store).getState()[action](), name);

    await editor.load();
    const others = await parents(page);
    // Shelf at 10 holds Box, one unit further. Box is a source and holds Cup.
    const ids = await page.evaluate(() => {
      const { spawnEntity } = (window.__EDITOR_STORE as Store).getState();
      return ([['Shelf', 10], ['Box', 1], ['Cup', 2], ['Tray', 11.5]] as const).map(([name, x]) => {
        const id = spawnEntity('cube', name, [x, 0, 0]);
        if (!id) throw new Error(`The engine did not spawn ${name}`);
        return id;
      });
    });
    await expect.poll(() => parents(page), soon).toMatchObject({ Shelf: null, Box: null, Cup: null, Tray: null });
    await page.evaluate(([shelf, box, cup]) => {
      const { reparentEntity } = (window.__EDITOR_STORE as Store).getState();
      reparentEntity(box, shelf);
      reparentEntity(cup, box);
    }, ids);
    const whole = { ...others, Shelf: null, Box: 'Shelf', Cup: 'Box', Tray: null };
    await expect.poll(() => parents(page), soon).toEqual(whole);
    const before = await saved(page);

    // The way the editor sends them: without a choice about the sources.
    await page.evaluate(([, box, , tray, kind]) => {
      const state = (window.__EDITOR_STORE as Store).getState();
      if (kind === 'combine') state.combineMeshes([box, tray]);
      else state.csgUnion(box, tray);
    }, [...ids, merge]);
    const result = merge === 'combine' ? 'Combined Mesh' : 'Union Result';
    const merged = { ...others, Shelf: null, Cup: result, [result]: null };
    await expect.poll(() => parents(page), soon).toEqual(merged);

    const after = await saved(page);
    // Cup stays at 10 + 1 + 2, and the shape covers Box at 11 and Tray at 11.5.
    expect(after.Cup.transform.position[0]).toBeCloseTo(13, 3);
    const shape = (after[result].proceduralMeshData ?? after[result].csgMeshData)!;
    const [low, high] = range(shape.positions, 0);
    expect(low).toBeCloseTo(10.5, 3);
    expect(high).toBeCloseTo(12, 3);

    await act('undo');
    await expect.poll(() => parents(page), soon).toEqual(whole);
    const undone = await saved(page);
    for (const name of ['Shelf', 'Box', 'Cup', 'Tray']) {
      expect(undone[name].transform).toEqual(before[name].transform);
    }

    await act('redo');
    await expect.poll(() => parents(page), soon).toEqual(merged);
    expect((await saved(page)).Cup.transform.position[0]).toBeCloseTo(13, 3);

    // When the sources stay, undo must not add a second copy of them. The copies would
    // share an id, so only the engine's own list shows them.
    await act('undo');
    await expect.poll(() => parents(page), soon).toEqual(whole);
    await page.evaluate(([, box, , tray, kind]) => {
      const state = (window.__EDITOR_STORE as Store).getState();
      if (kind === 'combine') state.combineMeshes([box, tray], false);
      else state.csgUnion(box, tray, false);
    }, [...ids, merge]);
    await expect.poll(() => parents(page), soon).toEqual({ ...whole, [result]: null });
    await act('undo');
    await expect.poll(() => parents(page), soon).toEqual(whole);
    const { entities } = JSON.parse(await save(page)) as { entities: SavedEntity[] };
    expect(entities.filter(({ name }) => ['Shelf', 'Box', 'Cup', 'Tray'].includes(name))).toHaveLength(4);

    if (merge === 'combine') {
      // A light has no shape. It is not used up, and the author is told.
      const lamp = await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().spawnEntity('point_light', 'Lamp', [3, 3, 3]));
      if (!lamp) throw new Error('The engine did not spawn Lamp');
      await expect.poll(() => parents(page), soon).toEqual({ ...whole, Lamp: null });
      await page.evaluate((all) => (window.__EDITOR_STORE as Store).getState().combineMeshes(all), [lamp, ids[1], ids[3]]);
      await expect.poll(() => parents(page), soon).toEqual({ ...merged, Lamp: null });
      await expect(page.getByText('Not combined: Lamp.', { exact: false })).toBeVisible(soon);
      await act('undo');
      await expect.poll(() => parents(page), soon).toEqual({ ...whole, Lamp: null });
      const lamps = (JSON.parse(await save(page)) as { entities: SavedEntity[] }).entities.filter(({ name }) => name === 'Lamp');
      expect(lamps.map(({ entityId }) => entityId)).toEqual([lamp]);
      return;
    }
    // Box covers 10.5 to 11.5 and Tray 11 to 12.
    for (const [cut, name, from, to] of [['csgSubtract', 'Subtract Result', 10.5, 11], ['csgIntersect', 'Intersect Result', 11, 11.5]] as const) {
      await page.evaluate(([action, box, tray]) => (window.__EDITOR_STORE as Store).getState()[action](box, tray), [cut, ids[1], ids[3]] as const);
      await expect.poll(() => parents(page), soon).toEqual({ ...others, Shelf: null, Cup: name, [name]: null });
      const cutScene = await saved(page);
      expect(cutScene.Cup.transform.position[0]).toBeCloseTo(13, 3);
      const [left, right] = range(cutScene[name].csgMeshData!.positions, 0);
      expect(left).toBeCloseTo(from, 3);
      expect(right).toBeCloseTo(to, 3);
      await act('undo');
      await expect.poll(() => parents(page), soon).toEqual(whole);
    }
  });
}
