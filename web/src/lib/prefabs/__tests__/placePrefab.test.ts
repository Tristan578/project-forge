// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ObjectState } from '@/lib/engine/objectState';
import { getOverriddenFields, sanitizeInstanceRecord, MAX_FOLLOWED } from '../prefabInstance';
import { placePrefabInstance, snapshotOf } from '../prefabScene';
import {
  addNestedPrefab, getPrefab, importPrefab, loadPrefabInstances, savePrefab, savePrefabInstancesToStorage, savePrefabsToStorage,
  type PrefabSnapshot,
} from '../prefabStore';
import { prefabEngine } from './prefabEngine';

const snapshot = (name: string, extra: Partial<PrefabSnapshot> = {}): PrefabSnapshot => ({
  entityType: 'cube', name,
  transform: { position: [1, 2, 3], rotation: [0, 0.1, 0], scale: [1, 1, 1] },
  material: { baseColor: [1, 0, 0, 1] } as PrefabSnapshot['material'],
  script: { source: 'let speed = 1;', enabled: true },
  ...extra,
});

let engine: ReturnType<typeof prefabEngine>;
beforeEach(() => {
  localStorage.clear();
  engine = prefabEngine();
});

describe('placing a linked prefab', () => {
  it('makes the object with everything the prefab has, and links it', async () => {
    const crate = savePrefab('Crate', '', '', snapshot('Crate'));
    const placed = await placePrefabInstance(engine.editor, 'Crate', { position: [5, 0, 5] });
    if (!placed.ok) throw new Error(placed.error);
    expect(engine.get(placed.value.entityId)).toMatchObject({
      entityType: 'cube', name: 'Crate',
      transform: { position: [5, 0, 5], scale: [1, 1, 1] },
      material: { baseColor: [1, 0, 0, 1] },
      script: { source: 'let speed = 1;', enabled: true },
    });
    expect(loadPrefabInstances()).toMatchObject([{ prefabId: crate.id, entityId: placed.value.entityId, overrides: {} }]);
    // The prefab itself stays where it was.
    expect(getPrefab(crate.id)!.snapshot.transform.position).toEqual([1, 2, 3]);
  });

  it('places every nested prefab inside, and all of it is one step', async () => {
    const [lamp, post, street] = ['Lamp', 'Post', 'Street'].map((name) => savePrefab(name, '', '', snapshot(name)));
    addNestedPrefab(post.id, lamp.id, { name: 'Bright lamp', material: { metallic: 1 } });
    addNestedPrefab(street.id, post.id);
    addNestedPrefab(street.id, post.id);
    const placed = await placePrefabInstance(engine.editor, street.id);
    if (!placed.ok) throw new Error(placed.error);

    const links = loadPrefabInstances();
    const at = (id: string | undefined) => engine.get(id!)!;
    expect(links.map((link) => [at(link.entityId).name, at(at(link.entityId).parentId ?? '')?.name])).toEqual([
      ['Street', undefined], ['Post', 'Street'], ['Bright lamp', 'Post'], ['Post', 'Street'], ['Bright lamp', 'Post'],
    ]);
    // An override of one value keeps the others of the prefab.
    expect(at(links[2].entityId).material).toMatchObject({ baseColor: [1, 0, 0, 1], metallic: 1 });
    expect(getOverriddenFields(links[2])).toEqual(['name', 'material']);
    expect(links[2].nestedIn).toEqual({ instanceId: links[1].instanceId, childId: getPrefab(post.id)!.children![0].instanceId });
    expect(engine.writes()).toHaveLength(1);
    engine.undo();
    expect(engine.all()).toEqual([]);
  });

  it.each([
    ['a game that runs', () => { engine.editor.store.engineMode = 'play'; }, 'Stop it first'],
    ['an engine that refuses', () => { engine.refusal.reason = 'missing field `baseColor`'; }, 'missing field `baseColor`'],
    ['an engine that is not there', () => { engine.dispatchCommand.mockReturnValue({ success: false }); }, 'did not answer'],
    ['an engine that makes nothing', () => { engine.dispatchCommand.mockImplementation((command, payload) => {
      if (command === 'write_prefab_objects') return { success: true };
      return prefabEngine().dispatchCommand(command, payload) as { success: true };
    }); }, 'did not make'],
  ])('places and links nothing with %s', async (_, prepare, reason) => {
    const crate = savePrefab('Crate', '', '', snapshot('Crate'));
    prepare();
    const placed = await placePrefabInstance(engine.editor, crate.id);
    expect(placed).toMatchObject({ ok: false, error: expect.stringContaining(reason) as string });
    expect(engine.all()).toEqual([]);
    expect(loadPrefabInstances()).toEqual([]);
  });

  it('places nothing when a nested prefab is gone, the link has no room, or the prefab grows without end', async () => {
    const crate = savePrefab('Crate', '', '', snapshot('Crate'));
    const place = async () => {
      const placed = await placePrefabInstance(engine.editor, crate.id);
      return placed.ok ? '' : placed.error;
    };
    savePrefabsToStorage([{ ...crate, children: [{ instanceId: 'c', prefabId: 'gone' }] }]);
    expect(await place()).toContain('gone');

    // Each one holds the one before it twice: 2^20 objects out of 20 small prefabs.
    savePrefabsToStorage([crate]);
    const tower = Array.from({ length: 20 }, (_, i) => savePrefab(`T${i}`, '', '', snapshot(`T${i}`)));
    tower.slice(1).forEach((prefab, i) => { addNestedPrefab(prefab.id, tower[i].id); addNestedPrefab(prefab.id, tower[i].id); });
    expect(await placePrefabInstance(engine.editor, 'T19')).toMatchObject({ ok: false, error: expect.stringContaining('more than 5000') as string });

    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
    expect(await place()).toContain('no room');
    full.mockRestore();
    expect(engine.writes()).toEqual([]);
    expect(loadPrefabInstances()).toEqual([]);
  });
});

describe('the link in a scene file', () => {
  it('keeps what the object follows and what it is nested in, and drops anything else', async () => {
    const [lamp, post] = ['Lamp', 'Post'].map((name) => savePrefab(name, '', '', snapshot(name)));
    addNestedPrefab(post.id, lamp.id, { name: 'Bright' });
    await placePrefabInstance(engine.editor, post.id);
    const links = loadPrefabInstances();
    expect(links[1].followed!.material).toHaveLength(1);
    expect(links[1].followed!.name).toBeUndefined();
    expect((JSON.parse(JSON.stringify(links)) as unknown[]).map(sanitizeInstanceRecord)).toEqual(links);

    const crafted = { ...links[1], followed: { script: ['ok', 7, 'x'.repeat(99), ...Array(50).fill('v')], constructor: ['a'], name: 'no' }, nestedIn: { instanceId: 1 } };
    const clean = sanitizeInstanceRecord(crafted)!;
    expect(clean.followed).toEqual({ script: Array(MAX_FOLLOWED).fill('v') });
    expect(clean).not.toHaveProperty('nestedIn');
  });
});

it('reads physics and particles that are switched off as none', () => {
  const object = { physics: { friction: 1 }, physicsEnabled: false, particle: {}, particleEnabled: false } as unknown as ObjectState;
  expect(snapshotOf(object)).toMatchObject({ physics: undefined, particle: undefined });
  expect(snapshotOf({ ...object, physicsEnabled: true }).physics).toEqual({ friction: 1 });
});

it('places a prefab that was imported from a file', async () => {
  const imported = importPrefab(JSON.stringify({ name: 'Rock', snapshot: snapshot('Rock') }))!;
  expect((await placePrefabInstance(engine.editor, imported.id)).ok).toBe(true);
  savePrefabInstancesToStorage([]);
});
