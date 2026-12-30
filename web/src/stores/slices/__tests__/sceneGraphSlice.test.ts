import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { create } from 'zustand';
import { createMockDispatch } from './sliceTestTemplate';
import {
  COMPLETION_MODE_HISTORY_LIMIT,
  createSceneGraphSlice,
  setSceneGraphDispatcher,
  type SceneGraphSlice,
} from '../sceneGraphSlice';
import type { SceneGraph, SceneNode } from '../types';

// SceneGraphSlice depends on external state (selectedIds, primaryId, etc.)
// so we compose a test store with the required extra fields.
type TestState = SceneGraphSlice & {
  selectedIds: Set<string>;
  primaryId: string | null;
  primaryName: string | null;
  primaryTransform: unknown | null;
  spawnTerrain: () => string | undefined;
  sceneModified: boolean;
};

const mockGraph: SceneGraph = {
  nodes: {
    'cam-1': { entityId: 'cam-1', name: 'Camera', parentId: null, children: [], components: ['Camera3d'], visible: true },
    'cube-1': { entityId: 'cube-1', name: 'Cube', parentId: null, children: ['sphere-1'], components: ['Mesh'], visible: true },
    'sphere-1': { entityId: 'sphere-1', name: 'Sphere', parentId: 'cube-1', children: [], components: ['Mesh'], visible: true },
  },
  rootIds: ['cam-1', 'cube-1'],
};

function createTestStore() {
  const spawnTerrainMock = vi.fn(() => 'terrain-generated-id');
  return {
    store: create<TestState>()((set, get, api) => ({
      ...createSceneGraphSlice(set, get, api),
      selectedIds: new Set<string>(),
      primaryId: null,
      primaryName: null,
      primaryTransform: null,
      spawnTerrain: spawnTerrainMock,
      sceneModified: false,
    })),
    spawnTerrainMock,
  };
}

describe('sceneGraphSlice', () => {
  let store: ReturnType<typeof createTestStore>['store'];
  let spawnTerrainMock: ReturnType<typeof createMockDispatch>;
  let mockDispatch: ReturnType<typeof createMockDispatch>;

  beforeEach(() => {
    mockDispatch = createMockDispatch();
    setSceneGraphDispatcher(mockDispatch);
    const created = createTestStore();
    store = created.store;
    spawnTerrainMock = created.spawnTerrainMock;
  });

  afterEach(() => {
    setSceneGraphDispatcher(null as unknown as (command: string, payload: unknown) => void);
  });

  describe('Initial state', () => {
    it('should start with empty scene graph', () => {
      expect(store.getState().sceneGraph).toEqual({ nodes: {}, rootIds: [] });
    });
  });

  describe('updateSceneGraph', () => {
    it('should replace scene graph', () => {
      store.getState().updateSceneGraph(mockGraph);
      expect(store.getState().sceneGraph.rootIds).toEqual(['cam-1', 'cube-1']);
      expect(Object.keys(store.getState().sceneGraph.nodes)).toHaveLength(3);
    });

    // completionMode gating (idea.FR-1.OP-04 / #9901): updateSceneGraph carries
    // the same `?? get().sceneGraph.completionMode` fallback as setFullGraph, but
    // any caller that rebuilds through this (deprecated) path instead of
    // setFullGraph hands back an engine payload with no completionMode key. Losing
    // the mode here would silently revert a sandbox/endless/narrative scene to the
    // `win` default on the next rebuild, and only setFullGraph was covered.
    it('should preserve completionMode across a rebuild that carries no mode', () => {
      store.getState().setFullGraph({ ...mockGraph, completionMode: 'sandbox' });
      // Simulate the engine payload: nodes/rootIds only, no completionMode key.
      store.getState().updateSceneGraph({ nodes: mockGraph.nodes, rootIds: mockGraph.rootIds });

      expect(store.getState().sceneGraph.completionMode).toBe('sandbox');
    });

    it('should let an explicit completionMode on the incoming graph win', () => {
      store.getState().setFullGraph({ ...mockGraph, completionMode: 'sandbox' });
      store.getState().updateSceneGraph({ ...mockGraph, completionMode: 'endless' });

      expect(store.getState().sceneGraph.completionMode).toBe('endless');
    });

    it('should stay undefined (legacy default) when neither side specifies a mode', () => {
      store.getState().updateSceneGraph({ nodes: {}, rootIds: [] });
      store.getState().updateSceneGraph(mockGraph);

      expect(store.getState().sceneGraph.completionMode).toBeUndefined();
    });
  });

  describe('toggleVisibility', () => {
    it('should toggle entity visibility off', () => {
      store.getState().updateSceneGraph(mockGraph);
      store.getState().toggleVisibility('cube-1');

      expect(store.getState().sceneGraph.nodes['cube-1'].visible).toBe(false);
    });

    it('should toggle entity visibility back on', () => {
      store.getState().updateSceneGraph(mockGraph);
      store.getState().toggleVisibility('cube-1');
      store.getState().toggleVisibility('cube-1');

      expect(store.getState().sceneGraph.nodes['cube-1'].visible).toBe(true);
    });

    it('should dispatch set_visibility', () => {
      store.getState().updateSceneGraph(mockGraph);
      store.getState().toggleVisibility('cam-1');

      expect(mockDispatch).toHaveBeenCalledWith('set_visibility', { entityId: 'cam-1', visible: false });
    });

    it('should no-op for unknown entity', () => {
      store.getState().updateSceneGraph(mockGraph);
      store.getState().toggleVisibility('unknown-1');

      expect(mockDispatch).not.toHaveBeenCalled();
    });
  });

  describe('renameEntity', () => {
    it('should rename entity in scene graph', () => {
      store.getState().updateSceneGraph(mockGraph);
      store.getState().renameEntity('cube-1', 'MyCube');

      expect(store.getState().sceneGraph.nodes['cube-1'].name).toBe('MyCube');
    });

    it('should dispatch rename_entity', () => {
      store.getState().updateSceneGraph(mockGraph);
      store.getState().renameEntity('cube-1', 'MyCube');

      expect(mockDispatch).toHaveBeenCalledWith('rename_entity', { entityId: 'cube-1', name: 'MyCube' });
    });

    it('should update primaryName when renaming primary entity', () => {
      store.getState().updateSceneGraph(mockGraph);
      store.setState({ primaryId: 'cube-1', primaryName: 'Cube' });
      store.getState().renameEntity('cube-1', 'NewCube');

      expect(store.getState().primaryName).toBe('NewCube');
    });

    it('should not update primaryName when renaming non-primary entity', () => {
      store.getState().updateSceneGraph(mockGraph);
      store.setState({ primaryId: 'cam-1', primaryName: 'Camera' });
      store.getState().renameEntity('cube-1', 'NewCube');

      expect(store.getState().primaryName).toBe('Camera');
    });

    it('should no-op for unknown entity', () => {
      store.getState().updateSceneGraph(mockGraph);
      store.getState().renameEntity('unknown-1', 'X');

      // Should still dispatch even for unknown (let Rust handle)
      expect(mockDispatch).toHaveBeenCalledWith('rename_entity', { entityId: 'unknown-1', name: 'X' });
    });
  });

  describe('spawnEntity', () => {
    it('should dispatch spawn_entity with a generated id and return it synchronously', () => {
      // The fresh-scene stale-primaryId bug (#8748) is fixed by generating the
      // entity id client-side, passing it into the command, AND returning it so
      // callers never have to read the async-updated primaryId.
      const returnedId = store.getState().spawnEntity('cube', 'MyCube');
      expect(typeof returnedId).toBe('string');
      // RFC-4122 v4 UUID shape
      expect(returnedId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
      expect(mockDispatch).toHaveBeenCalledWith('spawn_entity', {
        entityType: 'cube',
        name: 'MyCube',
        id: returnedId,
      });
    });

    // The manifest has documented `position` on spawn_entity all along and the
    // engine has always honored it (`SpawnEntityPayload.position` maps into
    // `SpawnRequest.position`), but the slice never forwarded it — so "spawn a
    // cube at 5, 0, 3" reported success and put the cube at the origin (PF-1112).
    it('should forward an explicit position into the dispatched payload', () => {
      const returnedId = store.getState().spawnEntity('cube', 'MyCube', [5, 0, 3]);
      expect(mockDispatch).toHaveBeenCalledWith('spawn_entity', {
        entityType: 'cube',
        name: 'MyCube',
        id: returnedId,
        position: [5, 0, 3],
      });
    });

    // The engine deserializes `position` as `Option<[f32; 3]>`, so the key must be
    // ABSENT (not present-and-undefined) when no position is given — otherwise the
    // engine's own default placement is overridden by a malformed field.
    it('should omit position entirely when the caller supplies none', () => {
      store.getState().spawnEntity('cube');
      const call = mockDispatch.mock.calls.find(([command]) => command === 'spawn_entity');
      expect(call).toBeDefined();
      expect(Object.keys(call![1] as object)).not.toContain('position');
    });

    // Terrain uses the separate spawn_terrain pipeline, but that pipeline now
    // honors a caller-supplied id, so spawnEntity must FORWARD what spawnTerrain
    // returns. Swallowing it left callers reading the async-only `primaryId`,
    // which is null on a fresh scene — the terrain was silently dropped (#8749).
    it('should call spawnTerrain for terrain type and forward its id', () => {
      const returnedId = store.getState().spawnEntity('terrain');
      expect(spawnTerrainMock).toHaveBeenCalled();
      expect(returnedId).toBe('terrain-generated-id');
      expect(mockDispatch).not.toHaveBeenCalledWith('spawn_entity', expect.anything());
    });

    it('should return undefined for terrain when spawnTerrain could not spawn', () => {
      spawnTerrainMock.mockReturnValueOnce(undefined as unknown as string);
      expect(store.getState().spawnEntity('terrain')).toBeUndefined();
    });

    // The engine's apply_spawn_requests only spawns primitive mesh/light types
    // via the spawn_entity command; sprite/gltf/csg/procedural/empty/icosphere
    // are created through other pipelines and would be silently dropped (a
    // `continue` arm), leaving a phantom id. spawnEntity must return undefined
    // for those so a caller's `if (!entityId)` guard surfaces a real failure
    // instead of dispatching follow-up commands against a non-existent entity.
    it.each(['sprite', 'gltf_model', 'csg_result', 'procedural_mesh', 'empty', 'icosphere'] as const)(
      'should NOT dispatch and should return undefined for non-spawnable type %s',
      (type) => {
        const returnedId = store.getState().spawnEntity(type);
        expect(returnedId).toBeUndefined();
        expect(mockDispatch).not.toHaveBeenCalledWith('spawn_entity', expect.anything());
      },
    );

    it('should return undefined (not a phantom id) when the engine dispatcher is not yet set', () => {
      // During the engine-loading window `dispatchCommand` is null. Returning a
      // freshly-minted UUID there would be a phantom reference — the command was
      // never sent, so no entity exists, yet a caller's `if (!entityId)` guard
      // would see a truthy id and queue follow-up commands against nothing.
      // spawnEntity must return undefined so callers treat it as a real failure.
      setSceneGraphDispatcher(null as unknown as (command: string, payload: unknown) => void);
      const returnedId = store.getState().spawnEntity('cube', 'MyCube');
      expect(returnedId).toBeUndefined();
    });
  });

  describe('clearScene', () => {
    it('asks the engine, and says whether it did it', () => {
      expect(store.getState().clearScene()).toBe(true);
      expect(mockDispatch).toHaveBeenCalledWith('clear_scene', {});
      setSceneGraphDispatcher(() => ({ success: false, error: 'no' }));
      expect(store.getState().clearScene()).toBe(false);
      setSceneGraphDispatcher(null as never);
      expect(store.getState().clearScene()).toBe(false);
    });
  });

  describe('deleteSelectedEntities', () => {
    it('should dispatch delete_entities with selected IDs', () => {
      store.setState({ selectedIds: new Set(['cube-1', 'cam-1']) });
      store.getState().deleteSelectedEntities();

      expect(mockDispatch).toHaveBeenCalledWith('delete_entities', {
        entityIds: expect.arrayContaining(['cube-1', 'cam-1']),
      });
    });

    it('should NOT clear selection state before WASM confirms deletion (regression for #7746)', () => {
      // Previously deleteSelectedEntities cleared selection optimistically,
      // which caused ghost state when WASM failed to delete the entity.
      // Now state is only cleared when the WASM engine emits SELECTION_CHANGED.
      store.setState({
        selectedIds: new Set(['cube-1']),
        primaryId: 'cube-1',
        primaryName: 'Cube',
        primaryTransform: { position: [0, 0, 0] },
      });
      store.getState().deleteSelectedEntities();

      // Selection must remain intact until WASM confirms via SELECTION_CHANGED
      expect(store.getState().selectedIds.has('cube-1')).toBe(true);
      expect(store.getState().primaryId).toBe('cube-1');
      expect(store.getState().primaryName).toBe('Cube');
    });

    it('should not dispatch when nothing is selected', () => {
      store.getState().deleteSelectedEntities();
      expect(mockDispatch).not.toHaveBeenCalled();
    });
  });

  describe('duplicateSelectedEntity', () => {
    it('should dispatch duplicate_entity for primary entity', () => {
      store.setState({ primaryId: 'cube-1' });
      store.getState().duplicateSelectedEntity();

      expect(mockDispatch).toHaveBeenCalledWith('duplicate_entity', { entityId: 'cube-1' });
    });

    it('should not dispatch when no primary entity', () => {
      store.getState().duplicateSelectedEntity();
      expect(mockDispatch).not.toHaveBeenCalled();
    });
  });

  describe('reparentEntity', () => {
    it('should dispatch reparent_entity', () => {
      store.getState().reparentEntity('sphere-1', 'cam-1', 0);

      expect(mockDispatch).toHaveBeenCalledWith('reparent_entity', {
        entityId: 'sphere-1',
        newParentId: 'cam-1',
        insertIndex: 0,
      });
    });

    it('should dispatch reparent to root with null parent', () => {
      store.getState().reparentEntity('sphere-1', null);

      expect(mockDispatch).toHaveBeenCalledWith('reparent_entity', {
        entityId: 'sphere-1',
        newParentId: null,
        insertIndex: undefined,
      });
    });
  });

  // ---------------------------------------------------------------------------
  // Incremental operations
  // ---------------------------------------------------------------------------

  describe('setFullGraph', () => {
    it('should replace the full scene graph', () => {
      store.getState().setFullGraph(mockGraph);
      expect(store.getState().sceneGraph.rootIds).toEqual(['cam-1', 'cube-1']);
      expect(Object.keys(store.getState().sceneGraph.nodes)).toHaveLength(3);
    });

    it('should overwrite an existing graph', () => {
      store.getState().setFullGraph(mockGraph);
      store.getState().setFullGraph({ nodes: {}, rootIds: [] });
      expect(store.getState().sceneGraph).toEqual({ nodes: {}, rootIds: [] });
    });

    // completionMode gating (idea.FR-1.OP-04 / #9901): the engine's
    // SceneGraphData has no completionMode field, so the SCENE_GRAPH_UPDATE
    // event handler (transformEvents.ts) always calls setFullGraph with a
    // payload where the key is entirely absent. Losing the mode here would
    // silently revert any sandbox/endless/narrative scene to `win` on the
    // very next entity edit.
    it('should preserve completionMode across an engine-driven rebuild that carries no mode', () => {
      store.getState().setFullGraph({ ...mockGraph, completionMode: 'sandbox' });
      // Simulate the engine's SCENE_GRAPH_UPDATE payload: nodes/rootIds only.
      store.getState().setFullGraph({ nodes: mockGraph.nodes, rootIds: mockGraph.rootIds });

      expect(store.getState().sceneGraph.completionMode).toBe('sandbox');
    });

    it('should let an explicit completionMode on the incoming graph win', () => {
      store.getState().setFullGraph({ ...mockGraph, completionMode: 'sandbox' });
      store.getState().setFullGraph({ ...mockGraph, completionMode: 'endless' });

      expect(store.getState().sceneGraph.completionMode).toBe('endless');
    });

    it('should stay undefined (legacy default) when neither side specifies a mode', () => {
      store.getState().setFullGraph({ nodes: {}, rootIds: [] });
      store.getState().setFullGraph(mockGraph);

      expect(store.getState().sceneGraph.completionMode).toBeUndefined();
    });

    // Without an explicit scene-boundary reset, this
    // fallback alone cannot tell "engine rebuilt the SAME scene" apart from
    // "a DIFFERENT scene just replaced this one" — both arrive with no
    // completionMode key. transformEvents.ts's SCENE_LOADED handler is that
    // boundary and clears the mode before the incoming scene's first
    // SCENE_GRAPH_UPDATE; this test reproduces that sequence end-to-end.
    it('should not leak a previous scene mode across a load/new-scene boundary reset', () => {
      store.getState().setFullGraph({ ...mockGraph, completionMode: 'sandbox' });
      // The SCENE_LOADED boundary (transformEvents.ts) clears the mode via a
      // raw store write, deliberately NOT setFullGraph's `??` fallback — `??`
      // cannot tell an explicitly-reset `completionMode: undefined` apart
      // from an absent key, so routing the reset through setFullGraph would
      // just fall back to the outgoing scene's 'sandbox' again.
      store.setState({ sceneGraph: { ...store.getState().sceneGraph, completionMode: undefined } });
      // The incoming scene's own SCENE_GRAPH_UPDATE, which — like every
      // engine payload — carries no completionMode key at all.
      store.getState().setFullGraph({ nodes: {}, rootIds: [] });

      expect(store.getState().sceneGraph.completionMode).toBeUndefined();
    });
  });

  describe('addNode', () => {
    const newRootNode: SceneNode = {
      entityId: 'light-1',
      name: 'PointLight',
      parentId: null,
      children: [],
      components: ['PointLight'],
      visible: true,
    };
    const newChildNode: SceneNode = {
      entityId: 'child-1',
      name: 'Child',
      parentId: 'cube-1',
      children: [],
      components: [],
      visible: true,
    };

    it('should insert a new root node', () => {
      store.getState().setFullGraph(mockGraph);
      store.getState().addNode(newRootNode);

      const { sceneGraph } = store.getState();
      expect(sceneGraph.nodes['light-1']).toEqual(newRootNode);
      expect(sceneGraph.rootIds).toContain('light-1');
    });

    // Both rootIds AND nodes key-collapse a repeated same-entityId addNode to a
    // single entry: rootIds via the `!rootIds.includes(entityId)` guard in
    // addNode, nodes via being an entityId-keyed record. A store-derived count of
    // either — e.g. `rootIds.filter(id => id === X).length` — is therefore always
    // 0 or 1 and can NEVER expose a duplicate-spawn regression for a fixed id;
    // the engine's own entity count is the only source that can. #10027 removed
    // one such vacuous E2E assertion; this guards the invariant that made it
    // vacuous so nobody re-adds a store-based duplicate counter.
    it('collapses a repeated same-id addNode to one rootIds entry and one node', () => {
      store.getState().setFullGraph(mockGraph);
      store.getState().addNode(newRootNode);
      store.getState().addNode(newRootNode);

      expect(store.getState().sceneGraph.rootIds.filter((id) => id === 'light-1')).toHaveLength(1);
      expect(
        Object.keys(store.getState().sceneGraph.nodes).filter((id) => id === 'light-1'),
      ).toHaveLength(1);
    });

    it('should attach child node to parent children list', () => {
      store.getState().setFullGraph(mockGraph);
      store.getState().addNode(newChildNode);

      const { sceneGraph } = store.getState();
      expect(sceneGraph.nodes['child-1']).toEqual(expect.objectContaining({ entityId: 'child-1' }));
      expect(sceneGraph.nodes['cube-1'].children).toContain('child-1');
    });

    it('should not add child to rootIds', () => {
      store.getState().setFullGraph(mockGraph);
      store.getState().addNode(newChildNode);

      expect(store.getState().sceneGraph.rootIds).not.toContain('child-1');
    });

    it('should add node even when parent does not exist yet', () => {
      store.getState().setFullGraph({ nodes: {}, rootIds: [] });
      store.getState().addNode(newChildNode);

      expect(store.getState().sceneGraph.nodes['child-1']).toEqual(expect.objectContaining({ entityId: 'child-1' }));
    });

    // completionMode gating (idea.FR-1.OP-04 / #9901): incremental mutators
    // must not silently drop an already-authored mode.
    it('should preserve completionMode across an incremental add', () => {
      store.getState().setFullGraph({ ...mockGraph, completionMode: 'endless' });
      store.getState().addNode(newRootNode);

      expect(store.getState().sceneGraph.completionMode).toBe('endless');
    });
  });

  describe('removeNode', () => {
    it('should remove a root node and update rootIds', () => {
      store.getState().setFullGraph(mockGraph);
      store.getState().removeNode('cam-1');

      const { sceneGraph } = store.getState();
      expect(sceneGraph.nodes['cam-1']).toBeUndefined();
      expect(sceneGraph.rootIds).not.toContain('cam-1');
    });

    it('should remove a child node and detach from parent', () => {
      store.getState().setFullGraph(mockGraph);
      store.getState().removeNode('sphere-1');

      const { sceneGraph } = store.getState();
      expect(sceneGraph.nodes['sphere-1']).toBeUndefined();
      expect(sceneGraph.nodes['cube-1'].children).not.toContain('sphere-1');
    });

    it('should be a no-op for unknown entity', () => {
      store.getState().setFullGraph(mockGraph);
      store.getState().removeNode('no-such-entity');

      expect(Object.keys(store.getState().sceneGraph.nodes)).toHaveLength(3);
    });

    // completionMode gating (idea.FR-1.OP-04 / #9901).
    it('should preserve completionMode across an incremental remove', () => {
      store.getState().setFullGraph({ ...mockGraph, completionMode: 'narrative' });
      store.getState().removeNode('sphere-1');

      expect(store.getState().sceneGraph.completionMode).toBe('narrative');
    });
  });

  describe('updateNode', () => {
    it('should patch name only', () => {
      store.getState().setFullGraph(mockGraph);
      store.getState().updateNode('cube-1', { name: 'PatchedCube' });

      const node = store.getState().sceneGraph.nodes['cube-1'];
      expect(node.name).toBe('PatchedCube');
      expect(node.visible).toBe(true); // unchanged
    });

    it('should patch visible only', () => {
      store.getState().setFullGraph(mockGraph);
      store.getState().updateNode('cube-1', { visible: false });

      expect(store.getState().sceneGraph.nodes['cube-1'].visible).toBe(false);
    });

    it('should move node from parent to root when parentId set to null', () => {
      store.getState().setFullGraph(mockGraph);
      store.getState().updateNode('sphere-1', { parentId: null });

      const { sceneGraph } = store.getState();
      expect(sceneGraph.nodes['sphere-1'].parentId).toBeNull();
      expect(sceneGraph.rootIds).toContain('sphere-1');
      // Detached from old parent
      expect(sceneGraph.nodes['cube-1'].children).not.toContain('sphere-1');
    });

    it('should reparent node from root to a new parent', () => {
      store.getState().setFullGraph(mockGraph);
      store.getState().updateNode('cam-1', { parentId: 'cube-1' });

      const { sceneGraph } = store.getState();
      expect(sceneGraph.nodes['cam-1'].parentId).toBe('cube-1');
      expect(sceneGraph.rootIds).not.toContain('cam-1');
      expect(sceneGraph.nodes['cube-1'].children).toContain('cam-1');
    });

    it('should be a no-op for unknown entity', () => {
      store.getState().setFullGraph(mockGraph);
      store.getState().updateNode('ghost-entity', { name: 'Ghost' });

      // Graph unchanged
      expect(Object.keys(store.getState().sceneGraph.nodes)).toHaveLength(3);
    });

    it('should patch multiple fields at once', () => {
      store.getState().setFullGraph(mockGraph);
      store.getState().updateNode('cube-1', { name: 'Multi', visible: false });

      const node = store.getState().sceneGraph.nodes['cube-1'];
      expect(node.name).toBe('Multi');
      expect(node.visible).toBe(false);
    });

    // completionMode gating (idea.FR-1.OP-04 / #9901).
    it('should preserve completionMode across an incremental update, including a reparent', () => {
      store.getState().setFullGraph({ ...mockGraph, completionMode: 'sandbox' });
      store.getState().updateNode('sphere-1', { parentId: null });

      expect(store.getState().sceneGraph.completionMode).toBe('sandbox');
    });
  });

  // The one action both the manual picker and the `set_completion_mode` chat
  // tool call (idea.FR-1.OP-04, #9998). Its history is the undo the picker's
  // Undo/Redo buttons drive: the engine's Ctrl+Z stack cannot hold a value the
  // engine never sees.
  describe('setCompletionMode', () => {
    it.each(['win', 'endless', 'sandbox', 'narrative'] as const)(
      'sets %s, marks the scene modified and records the previous mode for undo',
      (mode) => {
        store.getState().setFullGraph(mockGraph);

        const result = store.getState().setCompletionMode(mode);

        expect(result).toEqual({ ok: true, mode, changed: true });
        expect(store.getState().sceneGraph.completionMode).toBe(mode);
        expect(store.getState().sceneModified).toBe(true);
        // The legacy scene had no mode; that absence is what undo restores.
        expect(store.getState().completionModeHistory).toEqual({ past: [undefined], future: [] });
        // Only the mode moved: the graph itself is untouched.
        expect(store.getState().sceneGraph.nodes).toBe(mockGraph.nodes);
      },
    );

    it('rejects an unknown mode with the shared validator text and changes nothing', () => {
      store.getState().setFullGraph({ ...mockGraph, completionMode: 'sandbox' });

      const result = store.getState().setCompletionMode('puzzle');

      expect(result).toEqual({
        ok: false,
        error: 'Unknown completion mode "puzzle". Choose one of: win, endless, sandbox, narrative.',
      });
      expect(store.getState().sceneGraph.completionMode).toBe('sandbox');
      expect(store.getState().sceneModified).toBe(false);
      expect(store.getState().completionModeHistory).toEqual({ past: [], future: [] });
    });

    it('treats re-selecting the current mode as a no-op, not an undo step', () => {
      store.getState().setCompletionMode('endless');
      const result = store.getState().setCompletionMode('endless');

      expect(result).toEqual({ ok: true, mode: 'endless', changed: false });
      expect(store.getState().completionModeHistory.past).toHaveLength(1);
    });

    it('records an explicit win on a legacy scene, because the saved file changes', () => {
      // Absent and 'win' play identically, but only one of them writes the key.
      const result = store.getState().setCompletionMode('win');

      expect(result).toEqual({ ok: true, mode: 'win', changed: true });
      expect(store.getState().sceneGraph.completionMode).toBe('win');
    });

    it('undoes and redoes through the whole history, including back to the legacy absence', () => {
      store.getState().setCompletionMode('sandbox');
      store.getState().setCompletionMode('narrative');

      expect(store.getState().undoCompletionMode()).toBe(true);
      expect(store.getState().sceneGraph.completionMode).toBe('sandbox');
      expect(store.getState().undoCompletionMode()).toBe(true);
      expect(store.getState().sceneGraph.completionMode).toBeUndefined();
      expect(store.getState().undoCompletionMode()).toBe(false);

      expect(store.getState().redoCompletionMode()).toBe(true);
      expect(store.getState().sceneGraph.completionMode).toBe('sandbox');
      expect(store.getState().redoCompletionMode()).toBe(true);
      expect(store.getState().sceneGraph.completionMode).toBe('narrative');
      expect(store.getState().redoCompletionMode()).toBe(false);
    });

    it('marks the scene modified on undo and redo, so the reverted mode is saved too', () => {
      store.getState().setCompletionMode('sandbox');
      store.setState({ sceneModified: false });

      store.getState().undoCompletionMode();
      expect(store.getState().sceneModified).toBe(true);

      store.setState({ sceneModified: false });
      store.getState().redoCompletionMode();
      expect(store.getState().sceneModified).toBe(true);
    });

    it('drops the redo branch when a new mode is chosen after an undo', () => {
      store.getState().setCompletionMode('sandbox');
      store.getState().setCompletionMode('endless');
      store.getState().undoCompletionMode();

      store.getState().setCompletionMode('narrative');

      expect(store.getState().completionModeHistory).toEqual({ past: [undefined, 'sandbox'], future: [] });
      expect(store.getState().redoCompletionMode()).toBe(false);
    });

    it('bounds the history so a long session cannot grow it without limit', () => {
      const modes = ['win', 'endless', 'sandbox', 'narrative'] as const;
      for (let i = 0; i < 250; i += 1) store.getState().setCompletionMode(modes[i % modes.length]);

      expect(store.getState().completionModeHistory.past).toHaveLength(COMPLETION_MODE_HISTORY_LIMIT);
    });

    it('hydrates a persisted mode without inheriting outgoing dirty state or history', () => {
      store.getState().setCompletionMode('endless');
      expect(store.getState().sceneModified).toBe(true);

      store.getState().hydrateCompletionMode('narrative');

      expect(store.getState().sceneGraph.completionMode).toBe('narrative');
      expect(store.getState().completionModeHistory).toEqual({ past: [], future: [] });
      expect(store.getState().sceneModified).toBe(false);

      store.getState().hydrateCompletionMode(undefined);
      expect(store.getState().sceneGraph.completionMode).toBeUndefined();
    });

    it('keeps a manually chosen mode through a later engine rebuild of the same scene', () => {
      // An AI edit to entities comes back as SCENE_GRAPH_UPDATE / node events,
      // none of which carry a mode. The creator's choice must survive them.
      store.getState().setFullGraph(mockGraph);
      store.getState().setCompletionMode('sandbox');

      store.getState().setFullGraph({ ...mockGraph, rootIds: ['cube-1'] });
      store.getState().addNode({ entityId: 'n-1', name: 'New', parentId: null, children: [], components: [], visible: true });
      store.getState().removeNode('cam-1');

      expect(store.getState().sceneGraph.completionMode).toBe('sandbox');
    });
  });
});
