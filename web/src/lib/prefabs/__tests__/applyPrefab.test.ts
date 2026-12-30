// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { readPrefabDefinitions, readPrefabInstances, type SceneFileData } from '@/lib/scenes/sceneManager';
import { getOverriddenFields } from '../prefabInstance';
import { applyPrefab, placedInstances, placePrefabInstance } from '../prefabScene';
import { foldExportedSceneJson } from '../prefabSceneFold';
import {
  addNestedPrefab, getPrefab, loadPrefabInstances, loadPrefabs, mergeImportedPrefabDefinitions, savePrefab, savePrefabInstancesToStorage, updatePrefab,
  type Prefab, type PrefabSnapshot,
} from '../prefabStore';
import { prefabEngine } from './prefabEngine';

const red = [1, 0, 0, 1], green = [0, 1, 0, 1], blue = [0.1, 0.2, 0.7, 1];
const physics = { bodyType: 'dynamic', friction: 0.3 } as PrefabSnapshot['physics'];
const look = (baseColor: number[], extra: Partial<PrefabSnapshot> = {}): PrefabSnapshot => ({
  entityType: 'cube', name: 'Crate',
  transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
  material: { baseColor, metallic: 0.5, uvRotation: 0 } as PrefabSnapshot['material'],
  physics,
  ...extra,
});

let engine: ReturnType<typeof prefabEngine>;
let crate: Prefab;
const place = async (options?: Parameters<typeof placePrefabInstance>[2], id = crate.id) => {
  const placed = await placePrefabInstance(engine.editor, id, options);
  if (!placed.ok) throw new Error(placed.error);
  return placed.value.entityId;
};
const apply = async (from?: string, id = crate.id) => {
  const applied = await applyPrefab(engine.editor, id, from);
  if (!applied.ok) throw new Error(applied.error);
  return applied.value;
};
const color = (id: string) => engine.get(id)!.material!.baseColor;
const near = (values: number[]) => values.map((value) => expect.closeTo(value, 5) as number);

beforeEach(() => {
  localStorage.clear();
  engine = prefabEngine();
  crate = savePrefab('Crate', '', '', look(red));
});

describe('a changed prefab', () => {
  it('changes its objects, but not what was changed on one, given to it, or where it stands', async () => {
    const [plain, painted, special] = [await place(), await place({ position: [9, 0, 0] }), await place({ overrides: { script: { source: 'mine', enabled: true } } })];
    engine.edit(painted, { material: { baseColor: green } });
    updatePrefab(crate.id, look(blue, {
      physics: undefined,
      script: { source: 'theirs', enabled: true },
      transform: { position: [50, 50, 50], rotation: [0, 1, 0], scale: [2, 2, 2] },
    }));

    const before = engine.writes().length;
    expect(await apply()).toEqual({
      instances: 3, updated: 3, added: 0,
      kept: [{ entityId: painted, fields: ['material'] }, { entityId: special, fields: ['script'] }],
    });
    expect(engine.writes()).toHaveLength(before + 1);
    expect([color(plain), color(painted), color(special)]).toEqual([near(blue), green, near(blue)]);
    expect([plain, painted, special].map((id) => engine.get(id)!.script?.source)).toEqual(['theirs', 'theirs', 'mine']);
    expect([plain, painted].map((id) => engine.get(id)!.physicsEnabled)).toEqual([false, false]);
    expect(engine.get(painted)!.transform).toEqual({ position: [9, 0, 0], rotation: [0, 1, 0], scale: [2, 2, 2] });
    expect(loadPrefabInstances().map(getOverriddenFields)).toEqual([[], ['material'], ['script']]);
    expect(loadPrefabInstances()[1].overrides.material).toMatchObject({ baseColor: green });

    // Nothing left to do: the numbers the engine rounded are not a difference.
    expect(await apply()).toMatchObject({ updated: 0 });
    // And it stays so the next time.
    updatePrefab(crate.id, look(red));
    await apply();
    expect([color(plain), color(painted)]).toEqual([red, green]);
  });

  it('does not take an undone change for one that somebody made', async () => {
    const id = await place();
    for (const next of [blue, green]) {
      updatePrefab(crate.id, look(next));
      await apply();
    }
    engine.undo();
    engine.undo();
    expect(color(id)).toEqual(red);
    expect((await placedInstances(engine.editor, crate.id))![0].overridden).toEqual([]);
    expect(await apply()).toMatchObject({ updated: 1, kept: [] });
    expect(color(id)).toEqual(green);

    // A change of a person counts until that is undone.
    engine.edit(id, { material: { baseColor: red.map((value) => value / 2) } });
    expect((await placedInstances(engine.editor, crate.id))![0].overridden).toEqual(['material']);
    engine.undo();
    expect((await placedInstances(engine.editor, crate.id))![0].overridden).toEqual([]);
  });

  it('makes what was nested since, in every object, but not what was deleted from one', async () => {
    const lamp = savePrefab('Lamp', '', '', look(green, { name: 'Lamp' }));
    const [first, second] = [await place(), await place()];
    addNestedPrefab(crate.id, lamp.id, { name: 'Light' });
    expect(await apply()).toMatchObject({ instances: 2, updated: 0, added: 2 });
    const inside = (id: string) => loadPrefabInstances().filter(({ entityId }) => entityId && engine.get(entityId)?.parentId === id);
    expect([first, second].map((id) => inside(id).map(({ entityId }) => engine.get(entityId!)!.name))).toEqual([['Light'], ['Light']]);

    engine.remove(inside(first)[0].entityId!);
    expect(await apply()).toMatchObject({ added: 0 });
    // The nested one follows its own prefab, wherever it is.
    updatePrefab(lamp.id, look(blue, { name: 'Lamp' }));
    expect(await apply(undefined, lamp.id)).toMatchObject({ instances: 1, updated: 1, kept: [{ fields: ['name'] }] });
    expect(color(inside(second)[0].entityId!)).toEqual(near(blue));
  });

  it('is saved and opened again with the same ids and overrides, and they still count', async () => {
    const [plain, painted] = [await place(), await place()];
    engine.edit(painted, { material: { baseColor: green } });
    await apply();
    const saved = loadPrefabInstances();
    const file = foldExportedSceneJson(JSON.stringify({ entities: [] }), undefined);
    localStorage.clear();
    const data = JSON.parse(file) as SceneFileData;
    expect(mergeImportedPrefabDefinitions(readPrefabDefinitions(data))).toBe(true);
    savePrefabInstancesToStorage(readPrefabInstances(data));
    expect(loadPrefabInstances()).toEqual(saved);
    updatePrefab(crate.id, look(blue));
    await apply();
    expect([color(plain), color(painted)]).toEqual([near(blue), green]);
  });
});

describe('a prefab made like one of its objects', () => {
  it('takes everything but the name and the place, and the others follow', async () => {
    const [model, other] = [await place({ position: [3, 0, 0] }), await place()];
    engine.edit(model, { material: { baseColor: blue } });
    engine.edit(model, { name: 'My favourite' });
    engine.edit(model, { transform: { position: [4, 4, 4], rotation: [0, 0, 0], scale: [3, 3, 3] } });
    expect(await apply(model)).toMatchObject({ updated: 1, kept: [{ entityId: model, fields: ['name'] }] });
    expect(getPrefab(crate.id)!.snapshot).toMatchObject({ name: 'Crate', transform: { position: [0, 0, 0], scale: [3, 3, 3] } });
    expect(engine.get(other)).toMatchObject({ name: 'Crate', transform: { position: [0, 0, 0], scale: [3, 3, 3] }, material: { baseColor: near(blue) } });
    // The object it was made from follows it again.
    updatePrefab(crate.id, look(green));
    await apply();
    expect(color(model)).toEqual(green);
  });

  it.each([
    ['a built-in prefab', () => ['builtin_physics_crate', crate.id], 'built in'],
    ['an object of another shape', async () => [savePrefab('Ball', '', '', look(red, { entityType: 'sphere' })).id, await place()], 'is a sphere'],
    ['an object that is gone', () => [crate.id, 'gone'], 'no object with id gone'],
  ])('is refused for %s, and nothing changes', async (_, args, reason) => {
    const [id, from] = await args();
    const before = [loadPrefabs(), loadPrefabInstances(), engine.writes().length];
    expect(await applyPrefab(engine.editor, id, from)).toMatchObject({ ok: false, error: expect.stringContaining(reason) as string });
    expect([loadPrefabs(), loadPrefabInstances(), engine.writes().length]).toEqual(before);
  });
});

it('leaves the prefab, the links and the scene as they are when the engine refuses or a game runs', async () => {
  const id = await place();
  engine.edit(id, { material: { baseColor: green } });
  const before = [loadPrefabs(), loadPrefabInstances(), engine.all()];
  engine.refusal.reason = 'no';
  expect(await applyPrefab(engine.editor, crate.id, id)).toEqual({ ok: false, error: 'The engine refused it: no' });
  engine.refusal.reason = undefined;
  engine.editor.store.engineMode = 'paused';
  expect(await applyPrefab(engine.editor, crate.id, id)).toMatchObject({ ok: false });
  expect([loadPrefabs(), loadPrefabInstances(), engine.all()]).toEqual(before);
});
