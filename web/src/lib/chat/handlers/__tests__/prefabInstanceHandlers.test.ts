/** The assistant's linked prefabs (#10049). What they do in the scene: `lib/prefabs/__tests__`. */
// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { AGENT_TOOLS } from '@/lib/ai/spawnforgeAgent';
import { getChatTools } from '@/lib/chat/tools';
import { prefabEngine } from '@/lib/prefabs/__tests__/prefabEngine';
import { getPrefab, loadPrefabInstances, loadPrefabs, savePrefab, type PrefabSnapshot } from '@/lib/prefabs/prefabStore';
import { gameplayHandlers } from '../gameplayHandlers';
import type { ToolCallContext } from '../types';
import { createMockStore } from './handlerTestUtils';

const snapshot = (name: string): PrefabSnapshot => ({
  entityType: 'cube', name,
  transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
  material: { baseColor: [1, 0, 0, 1], metallic: 0.5, uvRotation: 0 } as PrefabSnapshot['material'],
});

let engine: ReturnType<typeof prefabEngine>;
let store: ToolCallContext['store'];
const run = (name: string, args: Record<string, unknown>) =>
  gameplayHandlers[name](args, { store, dispatchCommand: engine.dispatchCommand });

beforeEach(() => {
  localStorage.clear();
  engine = prefabEngine();
  store = createMockStore();
});

// `list_prefab_instances` only reads, and no such command is offered. An update says what it kept.
it('offers the three that change something to both models', () => {
  const chat = getChatTools().map((tool) => tool.name);
  for (const name of ['create_prefab_instance', 'nest_prefab', 'apply_prefab_to_instances']) {
    expect(chat).toContain(name);
    expect(Object.keys(AGENT_TOOLS)).toContain(name);
  }
});

it('places, lists, and updates from an object, and keeps what was changed on another', async () => {
  savePrefab('Crate', '', '', snapshot('Crate'));
  const place = async (extra: object) => (await run('create_prefab_instance', { prefabId: 'Crate', ...extra })).result as { entityId: string };
  const [plain, own, model] = [
    await place({ position: [1, 2, 3] }),
    await place({ overrides: { transform: { rotation: [0, 180, 0] }, material: { metallic: 1 } } }),
    await place({}),
  ];
  expect(engine.get(plain.entityId)!.transform!.position).toEqual([1, 2, 3]);
  // Degrees, as in update_transform. The engine takes radians.
  expect(engine.get(own.entityId)!.transform).toMatchObject({ rotation: [0, expect.closeTo(Math.PI, 5), 0], scale: [1, 1, 1] });
  expect(engine.get(own.entityId)!.material).toMatchObject({ baseColor: [1, 0, 0, 1], metallic: 1 });

  engine.edit(model.entityId, { material: { baseColor: [0, 0, 1, 1] } });
  expect(await run('apply_prefab_to_instances', { prefabId: 'Crate', fromEntityId: model.entityId })).toEqual({
    success: true,
    result: { instances: 3, updated: 1, added: 0, kept: [{ entityId: own.entityId, fields: ['transform', 'material'] }] },
  });
  expect(engine.get(plain.entityId)!.material!.baseColor).toEqual([0, 0, 1, 1]);
  expect((await run('list_prefab_instances', { prefabId: 'Crate' })).result).toMatchObject({ instances: [
    { entityId: plain.entityId, name: 'Crate', overriddenFields: [] },
    { entityId: own.entityId, overriddenFields: ['transform', 'material'] },
    { entityId: model.entityId, overriddenFields: [] },
  ] });
});

it('nests, and refuses a circle at any depth with the chain and without a change', async () => {
  const [a, b, c] = ['A', 'B', 'C'].map((name) => savePrefab(name, '', '', snapshot(name)));
  expect((await run('nest_prefab', { parentPrefabId: 'A', childPrefabId: 'B', overrides: { transform: { position: [0, 1, 0] } } })).success).toBe(true);
  expect(getPrefab(a.id)!.children).toMatchObject([{ prefabId: b.id, overrides: { transform: { position: [0, 1, 0] } } }]);
  await run('nest_prefab', { parentPrefabId: 'B', childPrefabId: 'C' });
  const before = [loadPrefabs(), loadPrefabInstances()];
  const chain = [c.id, a.id, b.id, c.id];
  expect(await run('nest_prefab', { parentPrefabId: 'C', childPrefabId: 'A' })).toEqual({
    success: false, error: `Cyclic prefab reference rejected: ${chain.join(' -> ')}`, result: { cycle: chain },
  });
  expect([loadPrefabs(), loadPrefabInstances()]).toEqual(before);
  expect(engine.writes()).toEqual([]);
});

describe('what is refused changes nothing', () => {
  it.each([
    ['create_prefab_instance', {}, 'prefabId'],
    ['create_prefab_instance', { prefabId: 'gone' }, 'Prefab not found'],
    // A script needs the approval that `set_script` asks for.
    ['create_prefab_instance', { prefabId: 'Crate', overrides: { script: { source: 'x', enabled: true } } }, 'script'],
    ['nest_prefab', { parentPrefabId: 'Crate', childPrefabId: 'builtin_player', overrides: { script: { source: 'x', enabled: true } } }, 'script'],
    ['nest_prefab', { parentPrefabId: 'builtin_player', childPrefabId: 'Crate' }, 'built-in'],
    ['apply_prefab_to_instances', { prefabId: 'gone' }, 'Prefab not found'],
    ['list_prefab_instances', { prefabId: 'gone' }, 'Prefab not found'],
  ])('%s %j', async (name, args, reason) => {
    savePrefab('Crate', '', '', snapshot('Crate'));
    const before = loadPrefabs();
    expect(await run(name, args)).toMatchObject({ success: false, error: expect.stringContaining(reason) as string });
    expect(loadPrefabs()).toEqual(before);
    expect(engine.writes()).toEqual([]);
  });

  it.each(['create_prefab_instance', 'apply_prefab_to_instances'])('%s while a game runs', async (name) => {
    savePrefab('Crate', '', '', snapshot('Crate'));
    store = createMockStore({ engineMode: 'play' });
    expect(await run(name, { prefabId: 'Crate' })).toEqual({ success: false, error: 'A game is running. Stop it first.' });
    expect(loadPrefabInstances()).toEqual([]);
  });
});
