// @vitest-environment jsdom
import type { GameSession } from '@/lib/gameSession/gameSession';
import { setRunningSession } from '@/lib/gameSession/runningSession';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createMockSetGet, createMockActions, type StoreState } from './eventTestUtils';

// Mock the editor store module
vi.mock('@/stores/editorStore', () => ({
  useEditorStore: {
    getState: vi.fn(),
    setState: vi.fn(),
    subscribe: vi.fn(),
  },
}));

// The Web Audio graph is a module singleton with real `AudioContext` nodes
// behind it. Mocking it keeps this suite about the EVENT wiring, and gives the
// entity-delete case a spy to assert against.
vi.mock('@/lib/audio/entityAudioGraph', () => ({
  releaseEntityAudio: vi.fn(),
  resetEntityAudioGraphForScene: vi.fn(),
}));

vi.mock('@/lib/toast', async (importOriginal) => ({ ...await importOriginal<object>(), showError: vi.fn() }));

import { askToMove } from '@/lib/engine/reparentResults';
import { showError } from '@/lib/toast';
import { useEditorStore } from '@/stores/editorStore';
import { releaseEntityAudio, resetEntityAudioGraphForScene } from '@/lib/audio/entityAudioGraph';
import { handleTransformEvent } from '../transformEvents';
import * as autoSave from '@/lib/storage/autoSave';
import { CHECKPOINT_EXPORT_PREFIX, SCENE_LOADED_EVENT } from '@/lib/scenes/checkpointRecovery';
import { SCENE_EXPORTED_EVENT } from '@/lib/engine/sceneExportWire';
import { stageSceneAudio, clearStagedSceneAudio } from '@/lib/audio/sceneAudioManifest';
import { stageSceneCompletionMode, takeStagedSceneCompletionMode } from '@/lib/scenes/sceneCompletionMode';
import { createSceneTestStore } from '@/stores/slices/__tests__/sceneSliceTestStore';
import { setSceneDispatcher } from '@/stores/slices/sceneSlice';
import { createCheckpoint, saveProjectScenes } from '@/lib/scenes/sceneManager';
import { projectFixture, sceneFixture } from '@/lib/scenes/__tests__/sceneFixture';
import {
  readEntityObservation,
  clearEntityObservations,
} from '@/lib/game-creation/engineObservation';
import {
  savePrefabInstancesToStorage,
  stagePrefabInstancesForExport,
  savePrefab,
} from '@/lib/prefabs/prefabStore';

describe('handleTransformEvent', () => {
  let actions: ReturnType<typeof createMockActions>;
  let mockSetGet: ReturnType<typeof createMockSetGet>;

  beforeEach(() => {
    vi.clearAllMocks();
    actions = createMockActions();
    mockSetGet = createMockSetGet();
    vi.mocked(useEditorStore.getState).mockReturnValue(actions as unknown as StoreState);
  });

  it('returns false for unknown event types', () => {
    const result = handleTransformEvent(
      'UNKNOWN_EVENT',
      {},
      mockSetGet.set,
      mockSetGet.get
    );
    expect(result).toBe(false);
  });

  // #9899: the answer to a `get_entity_details` query lands here and feeds the
  // confirmed-effect cache the orchestrator's `observeEntity` reads.
  describe('QUERY_ENTITY_DETAILS', () => {
    beforeEach(() => clearEntityObservations());

    it('records the queried entity into the observation cache and consumes the event', () => {
      const result = handleTransformEvent(
        'QUERY_ENTITY_DETAILS',
        { entityId: 'crate-1', position: [1, 2, 3], rotation: [0, 0, 0], scale: [1, 1, 1] },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(readEntityObservation('crate-1')).toEqual({
        entityId: 'crate-1',
        transform: { position: [1, 2, 3], rotation: [0, 0, 0], scale: [1, 1, 1] },
      });
    });
  });

  describe('SELECTION_CHANGED', () => {
    it('calls setSelection with selectedIds, primaryId, and primaryName', () => {
      const payload = {
        selectedIds: ['entity-1', 'entity-2'],
        primaryId: 'entity-1',
        primaryName: 'MyCube',
      };

      const result = handleTransformEvent(
        'SELECTION_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setSelection).toHaveBeenCalledWith(
        ['entity-1', 'entity-2'],
        'entity-1',
        'MyCube'
      );
    });

    it('handles empty selection', () => {
      const payload = {
        selectedIds: [],
        primaryId: null,
        primaryName: null,
      };

      const result = handleTransformEvent(
        'SELECTION_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setSelection).toHaveBeenCalledWith([], null, null);
    });

    it('clears primaryTransform when primaryId becomes null (regression for #7746)', () => {
      // When WASM confirms entity deletion it emits SELECTION_CHANGED with null
      // primaryId. We must clear primaryTransform so the inspector does not show
      // stale data for the deleted entity.
      const payload = {
        selectedIds: [],
        primaryId: null,
        primaryName: null,
      };

      handleTransformEvent('SELECTION_CHANGED', payload, mockSetGet.set, mockSetGet.get);

      expect(useEditorStore.setState).toHaveBeenCalledWith({ primaryTransform: null });
    });

    it('does NOT clear primaryTransform when a non-null entity is selected', () => {
      // Only clear transform on deselect, not on a normal selection change.
      const payload = {
        selectedIds: ['entity-1'],
        primaryId: 'entity-1',
        primaryName: 'Cube',
      };

      handleTransformEvent('SELECTION_CHANGED', payload, mockSetGet.set, mockSetGet.get);

      // setState should NOT have been called with primaryTransform: null
      const calls = vi.mocked(useEditorStore.setState).mock.calls;
      const clearedTransform = calls.some(
        (call) => call[0] && typeof call[0] === 'object' && 'primaryTransform' in (call[0] as object) && (call[0] as { primaryTransform: unknown }).primaryTransform === null
      );
      expect(clearedTransform).toBe(false);
    });
  });

  describe('SCENE_GRAPH_UPDATE', () => {
    it('calls setFullGraph with payload and marks scene as modified', () => {
      vi.mocked(useEditorStore.getState).mockReturnValue({ ...useEditorStore.getState(), engineMode: 'edit', sceneGraph: { nodes: {}, rootIds: [] } });
      const sceneGraph = { nodes: { 'entity-1': { entityId: 'entity-1', name: 'Cube', parentId: null, children: [], components: ['cube'], visible: true } }, rootIds: ['entity-1'] };

      const result = handleTransformEvent(
        'SCENE_GRAPH_UPDATE',
        sceneGraph,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setFullGraph).toHaveBeenCalledWith(sceneGraph);
      expect(useEditorStore.setState).toHaveBeenCalledWith({ sceneModified: true });
    });

    it('does not take what a running game does for an edit', () => {
      vi.mocked(useEditorStore.getState).mockReturnValue({ ...useEditorStore.getState(), engineMode: 'play' });
      handleTransformEvent('SCENE_GRAPH_UPDATE', { nodes: {}, rootIds: [] }, mockSetGet.set, mockSetGet.get);
      expect(actions.setFullGraph).toHaveBeenCalled();
      expect(useEditorStore.setState).not.toHaveBeenCalledWith({ sceneModified: true });
    });

    it('calls recomputeLightState with the full graph payload', () => {
      const sceneGraph = {
        nodes: {
          'd1': { entityId: 'd1', name: 'Sun', parentId: null, children: [], components: ['DirectionalLight'], visible: true },
          'cube': { entityId: 'cube', name: 'Cube', parentId: null, children: [], components: ['Mesh'], visible: true },
        },
        rootIds: ['d1', 'cube'],
      };

      handleTransformEvent('SCENE_GRAPH_UPDATE', sceneGraph, mockSetGet.set, mockSetGet.get);

      expect(actions.recomputeLightState).toHaveBeenCalledWith(sceneGraph);
    });
  });

  describe('ENGINE_MODE_CHANGED', () => {
    it('belongs to the game while that starts again, and the editor stays in Play', () => {
      const engineMode = vi.fn(() => true);
      const isRestarting = vi.fn(() => true);
      setRunningSession({ isRestarting, engineMode } as unknown as GameSession);
      handleTransformEvent('ENGINE_MODE_CHANGED', { mode: 'edit' }, mockSetGet.set, mockSetGet.get);
      expect(engineMode).toHaveBeenCalledExactlyOnceWith('edit');
      expect(useEditorStore.setState).not.toHaveBeenCalled();

      handleTransformEvent('ENGINE_MODE_CHANGED', { mode: 'play' }, mockSetGet.set, mockSetGet.get);
      expect(useEditorStore.setState).toHaveBeenCalledExactlyOnceWith({ engineMode: 'play' });

      isRestarting.mockReturnValue(false);
      handleTransformEvent('ENGINE_MODE_CHANGED', { mode: 'edit' }, mockSetGet.set, mockSetGet.get);
      expect(useEditorStore.setState).toHaveBeenCalledWith({ engineMode: 'edit' });
      setRunningSession(null);
    });
  });

  describe('SCENE_NODE_ADDED', () => {
    it('calls addNode with the node payload', () => {
      const node = {
        entityId: 'p1',
        name: 'PointLight',
        parentId: null,
        children: [],
        components: ['PointLight'],
        visible: true,
      };

      const result = handleTransformEvent('SCENE_NODE_ADDED', node, mockSetGet.set, mockSetGet.get);

      expect(result).toBe(true);
      expect(actions.addNode).toHaveBeenCalledWith(node);
    });

    it('calls onLightNodeAdded with the node when adding a light entity', () => {
      const node = {
        entityId: 'p1',
        name: 'PointLight',
        parentId: null,
        children: [],
        components: ['PointLight'],
        visible: true,
      };

      handleTransformEvent('SCENE_NODE_ADDED', node, mockSetGet.set, mockSetGet.get);

      expect(actions.onLightNodeAdded).toHaveBeenCalledWith(node);
    });

    it('calls onLightNodeAdded even for non-light nodes (slice decides whether to update)', () => {
      const node = {
        entityId: 'cube1',
        name: 'Cube',
        parentId: null,
        children: [],
        components: ['Mesh'],
        visible: true,
      };

      handleTransformEvent('SCENE_NODE_ADDED', node, mockSetGet.set, mockSetGet.get);

      expect(actions.onLightNodeAdded).toHaveBeenCalledWith(node);
    });
  });

  describe('SCENE_NODE_REMOVED', () => {
    it('calls removeNode with entityId', () => {
      // Prime the graph so removedNode lookup succeeds
      const existingNode = {
        entityId: 'p1',
        name: 'PointLight',
        parentId: null,
        children: [],
        components: ['PointLight'],
        visible: true,
      };
      vi.mocked(useEditorStore.getState).mockReturnValue({
        ...actions,
        sceneGraph: { nodes: { p1: existingNode }, rootIds: ['p1'] },
      } as unknown as StoreState);

      const result = handleTransformEvent(
        'SCENE_NODE_REMOVED',
        { entityId: 'p1' },
        mockSetGet.set,
        mockSetGet.get,
      );

      expect(result).toBe(true);
      expect(actions.removeNode).toHaveBeenCalledWith('p1');
    });

    it('calls onLightNodeRemoved with the removed node components', () => {
      const existingNode = {
        entityId: 's1',
        name: 'SpotLight',
        parentId: null,
        children: [],
        components: ['SpotLight'],
        visible: true,
      };
      vi.mocked(useEditorStore.getState).mockReturnValue({
        ...actions,
        sceneGraph: { nodes: { s1: existingNode }, rootIds: ['s1'] },
      } as unknown as StoreState);

      handleTransformEvent('SCENE_NODE_REMOVED', { entityId: 's1' }, mockSetGet.set, mockSetGet.get);

      expect(actions.onLightNodeRemoved).toHaveBeenCalledWith(['SpotLight']);
    });

    it('does not call onLightNodeRemoved when the entity is not in the scene graph', () => {
      vi.mocked(useEditorStore.getState).mockReturnValue({
        ...actions,
        sceneGraph: { nodes: {}, rootIds: [] },
      } as unknown as StoreState);

      handleTransformEvent('SCENE_NODE_REMOVED', { entityId: 'ghost' }, mockSetGet.set, mockSetGet.get);

      expect(actions.onLightNodeRemoved).not.toHaveBeenCalled();
    });

    it('drops the entity from both halves of the audio state', () => {
      // `entityAudio` in the store is what the inspector and the AI's scene
      // context read; the Web Audio graph is what actually makes noise. A
      // deleted entity that only left one of them would either keep a dead
      // sound in the panel or keep a live node playing with nothing to stop it.
      vi.mocked(useEditorStore.getState).mockReturnValue({
        ...actions,
        sceneGraph: { nodes: {}, rootIds: [] },
      } as unknown as StoreState);

      handleTransformEvent('SCENE_NODE_REMOVED', { entityId: 'a1' }, mockSetGet.set, mockSetGet.get);

      expect(actions.setEntityAudio).toHaveBeenCalledWith('a1', null);
      expect(releaseEntityAudio).toHaveBeenCalledWith('a1');
    });

    it('releases audio for an entity the scene graph never knew about', () => {
      // The audio teardown sits OUTSIDE the `if (removedNode)` guard on
      // purpose: an entity can carry audio while its graph node has already
      // gone, and a guarded release would leak the node forever.
      vi.mocked(useEditorStore.getState).mockReturnValue({
        ...actions,
        sceneGraph: { nodes: {}, rootIds: [] },
      } as unknown as StoreState);

      handleTransformEvent(
        'SCENE_NODE_REMOVED',
        { entityId: 'ghost' },
        mockSetGet.set,
        mockSetGet.get,
      );

      expect(actions.onLightNodeRemoved).not.toHaveBeenCalled();
      expect(releaseEntityAudio).toHaveBeenCalledWith('ghost');
    });
  });

  describe('TRANSFORM_CHANGED', () => {
    it('calls setPrimaryTransform with the transform data', () => {
      actions.primaryId = 'entity-1';
      const transformData = {
        entityId: 'entity-1',
        position: { x: 1, y: 2, z: 3 },
        rotation: { x: 0, y: 45, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      };

      const result = handleTransformEvent(
        'TRANSFORM_CHANGED',
        transformData,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setPrimaryTransform).toHaveBeenCalledWith(transformData);
    });

    /**
     * The resync drain emits TRANSFORM_CHANGED for whichever entity an undo
     * moved, and for every entity a snapshot restore brings back. Writing one of
     * those into `primaryTransform` is not a cosmetic error: the inspector edits
     * with `updateTransform(primaryId, ...)` seeded from that buffer, so the next
     * nudge would teleport the SELECTED entity onto the foreign position.
     */
    it('ignores a transform for an entity that is not the primary selection', async () => {
      actions.primaryId = 'entity-1';

      const result = handleTransformEvent(
        'TRANSFORM_CHANGED',
        {
          entityId: 'some-other-entity',
          position: { x: 9, y: 9, z: 9 },
          rotation: { x: 0, y: 0, z: 0 },
          scale: { x: 1, y: 1, z: 1 },
        },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      // The gate re-checks on a microtask, so drain it before asserting the
      // negative — otherwise this passes for the wrong reason.
      await Promise.resolve();
      expect(actions.setPrimaryTransform).not.toHaveBeenCalled();
    });

    /**
     * Selection resolves one microtask late (SELECTION_CHANGED is coalesced by
     * `createSelectionBatcher`), so a payload arriving for the entity the user
     * just picked must not be dropped outright.
     */
    it('applies a transform for an entity that becomes primary on the next microtask', async () => {
      actions.primaryId = 'old-entity';
      Object.defineProperty(actions, 'describedId', { configurable: true, value: 'new-entity' });

      handleTransformEvent(
        'TRANSFORM_CHANGED',
        {
          entityId: 'new-entity',
          position: { x: 1, y: 1, z: 1 },
          rotation: { x: 0, y: 0, z: 0 },
          scale: { x: 1, y: 1, z: 1 },
        },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(actions.setPrimaryTransform).not.toHaveBeenCalled();
      actions.primaryId = 'new-entity';
      await Promise.resolve();
      expect(actions.setPrimaryTransform).toHaveBeenCalledTimes(1);
    });

    /** No entity id means nothing can be gated on, so nothing is written. */
    it('drops a payload with no entityId', async () => {
      actions.primaryId = 'entity-1';

      const result = handleTransformEvent(
        'TRANSFORM_CHANGED',
        { position: { x: 1, y: 2, z: 3 } },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      await Promise.resolve();
      expect(actions.setPrimaryTransform).not.toHaveBeenCalled();
    });
  });

  describe('HISTORY_CHANGED', () => {
    it('calls setHistoryState with canUndo, canRedo, and descriptions', () => {
      const payload = {
        canUndo: true,
        canRedo: false,
        undoDescription: 'Move Cube',
        redoDescription: null,
      };

      const result = handleTransformEvent(
        'HISTORY_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setHistoryState).toHaveBeenCalledWith(
        true,
        false,
        'Move Cube',
        null
      );
    });

    it('handles both undo and redo available', () => {
      const payload = {
        canUndo: true,
        canRedo: true,
        undoDescription: 'Rename Entity',
        redoDescription: 'Scale Sphere',
      };

      const result = handleTransformEvent(
        'HISTORY_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setHistoryState).toHaveBeenCalledWith(
        true,
        true,
        'Rename Entity',
        'Scale Sphere'
      );
    });
  });

  describe('SNAP_SETTINGS_CHANGED', () => {
    it('calls setSnapSettings with the snap settings payload', () => {
      const snapSettings = {
        positionSnap: true,
        rotationSnap: true,
        scaleSnap: false,
        positionStep: 0.5,
        rotationStep: 15,
        scaleStep: 0.1,
      };

      const result = handleTransformEvent(
        'SNAP_SETTINGS_CHANGED',
        snapSettings,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setSnapSettings).toHaveBeenCalledWith(snapSettings);
    });
  });

  describe('VIEW_PRESET_CHANGED', () => {
    it('calls setCurrentCameraPreset with the preset', () => {
      const payload = { preset: 'top', displayName: 'Top' };

      const result = handleTransformEvent(
        'VIEW_PRESET_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setCurrentCameraPreset).toHaveBeenCalledWith('top');
    });

    it('handles null displayName', () => {
      const payload = { preset: 'perspective', displayName: null };

      const result = handleTransformEvent(
        'VIEW_PRESET_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setCurrentCameraPreset).toHaveBeenCalledWith('perspective');
    });
  });

  describe('COORDINATE_MODE_CHANGED', () => {
    it('sets coordinateMode to world via setState', () => {
      const payload = { mode: 'world', displayName: 'World' };

      const result = handleTransformEvent(
        'COORDINATE_MODE_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(useEditorStore.setState).toHaveBeenCalledWith({ coordinateMode: 'world' });
    });

    it('sets coordinateMode to local via setState', () => {
      const payload = { mode: 'local', displayName: 'Local' };

      const result = handleTransformEvent(
        'COORDINATE_MODE_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(useEditorStore.setState).toHaveBeenCalledWith({ coordinateMode: 'local' });
    });
  });

  describe('REPARENT_RESULT', () => {
    it('answers the request that it belongs to, which then reports a refusal itself', async () => {
      const ids: string[] = [];
      const ask = () => askToMove((id) => { ids.push(id); });
      const [first, second] = [ask(), ask()];
      vi.mocked(showError).mockClear();
      const result = (payload: object) =>
        handleTransformEvent('REPARENT_RESULT', { entityId: 'entity-1', error: null, ...payload }, mockSetGet.set, mockSetGet.get);
      result({ success: false, error: 'No', requestId: ids[1] });
      expect(await second).toEqual({ state: 'refused', reason: 'No' });
      expect(showError).not.toHaveBeenCalled();
      result({ success: true, requestId: ids[0] });
      expect(await first).toEqual({ state: 'moved' });
    });

    it('returns true on successful reparent', () => {
      const payload = { success: true, entityId: 'entity-1' };

      const result = handleTransformEvent(
        'REPARENT_RESULT',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
    });

    it('logs error on failed reparent', () => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const payload = {
        success: false,
        entityId: 'entity-1',
        error: 'Circular dependency detected',
      };

      const result = handleTransformEvent(
        'REPARENT_RESULT',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'Failed to reparent entity entity-1: Circular dependency detected'
      );
      expect(showError).toHaveBeenCalledExactlyOnceWith(
        "Couldn't move the object in the hierarchy. Circular dependency detected.", { id: 'reparent-refused' });

      consoleErrorSpy.mockRestore();
    });
  });

  it('names the object that could not be moved', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(showError).mockClear();
    vi.mocked(useEditorStore.getState).mockReturnValue({
      ...actions, sceneGraph: { nodes: { a: { name: 'x'.repeat(70) } }, rootIds: ['a'] },
    } as unknown as StoreState);
    handleTransformEvent('REPARENT_RESULT', { success: false, entityId: 'a', error: 'No' }, mockSetGet.set, mockSetGet.get);
    expect(showError).toHaveBeenCalledExactlyOnceWith(
      `Couldn't move "${'x'.repeat(60)}…" in the hierarchy. No.`, { id: 'reparent-refused' });
    consoleErrorSpy.mockRestore();
  });

  describe('ENGINE_MODE_CHANGED', () => {
    it('sets engineMode to play via setState', () => {
      const payload = { mode: 'play' };

      const result = handleTransformEvent(
        'ENGINE_MODE_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(useEditorStore.setState).toHaveBeenCalledWith({ engineMode: 'play' });
    });

    it('sets engineMode to edit via setState', () => {
      const payload = { mode: 'edit' };

      const result = handleTransformEvent(
        'ENGINE_MODE_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(useEditorStore.setState).toHaveBeenCalledWith({ engineMode: 'edit' });
    });

    it('sets engineMode to paused via setState', () => {
      const payload = { mode: 'paused' };

      const result = handleTransformEvent(
        'ENGINE_MODE_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(useEditorStore.setState).toHaveBeenCalledWith({ engineMode: 'paused' });
    });
  });

  describe('SCENE_EXPORTED', () => {
    it('forwards checkpoint exports without overwriting recovery or autosave state', () => {
      vi.mocked(useEditorStore.getState).mockReturnValue({ ...actions, autoSaveEnabled: true } as unknown as StoreState);
      localStorage.setItem('forge:autosave', 'previous autosave');
      sessionStorage.setItem('forge:scene-last-json', 'previous recovery');
      const storageWrite = vi.spyOn(Storage.prototype, 'setItem');
      const cacheWrite = vi.spyOn(autoSave, 'keepRecoveryCopy');
      const receive = vi.fn();
      window.addEventListener(SCENE_EXPORTED_EVENT, receive);
      const payload = { json: '{"entities":[]}', name: 'Recovery candidate', requestId: CHECKPOINT_EXPORT_PREFIX + 'capture-42' };
      try {
        expect(handleTransformEvent('SCENE_EXPORTED', payload, mockSetGet.set, mockSetGet.get)).toBe(true);
        expect(receive).toHaveBeenCalledTimes(1);
        expect(receive).toHaveBeenCalledWith(expect.objectContaining({ detail: payload }));
        expect(storageWrite).not.toHaveBeenCalled();
        expect(cacheWrite).not.toHaveBeenCalled();
        expect(useEditorStore.setState).not.toHaveBeenCalled();
        expect(localStorage.getItem('forge:autosave')).toBe('previous autosave');
        expect(sessionStorage.getItem('forge:scene-last-json')).toBe('previous recovery');
      } finally {
        window.removeEventListener(SCENE_EXPORTED_EVENT, receive);
        storageWrite.mockRestore();
        cacheWrite.mockRestore();
        localStorage.clear();
        sessionStorage.clear();
      }
    });

    it('dispatches forge:scene-exported DOM event', () => {
      const dispatchSpy = vi.spyOn(window, 'dispatchEvent');
      vi.mocked(useEditorStore.getState).mockReturnValue({ ...actions, autoSaveEnabled: false } as unknown as StoreState);

      const payload = { json: '{"entities":[]}', name: 'MyScene' };

      const result = handleTransformEvent(
        'SCENE_EXPORTED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(dispatchSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'forge:scene-exported',
          detail: { json: '{"entities":[]}', name: 'MyScene' },
        })
      );

      dispatchSpy.mockRestore();
    });

    it('forwards the engine requestId onto the DOM event detail', () => {
      // The correlation token is what lets a listener tell its own export from
      // one someone else triggered (PF-1103) — dropping it here silently
      // reinstates the cross-talk.
      const dispatchSpy = vi.spyOn(window, 'dispatchEvent');
      vi.mocked(useEditorStore.getState).mockReturnValue({ ...actions, autoSaveEnabled: false } as unknown as StoreState);

      handleTransformEvent(
        'SCENE_EXPORTED',
        { json: '{"entities":[]}', name: 'MyScene', requestId: 'req-abc' },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(dispatchSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          detail: { json: '{"entities":[]}', name: 'MyScene', requestId: 'req-abc' },
        })
      );

      dispatchSpy.mockRestore();
    });

    it('runs its persistence side effects even for an uncorrelated export', () => {
      // The autosave write and the sceneModified reset mean "the scene was
      // exported", not "my request was answered" — they must never become
      // conditional on the correlation id.
      vi.mocked(useEditorStore.getState).mockReturnValue({ ...actions, autoSaveEnabled: true } as unknown as StoreState);
      const mockSetItem = vi.fn();
      const origLocalStorage = globalThis.localStorage;
      Object.defineProperty(globalThis, 'localStorage', {
        value: { ...origLocalStorage, setItem: mockSetItem, getItem: vi.fn(), removeItem: vi.fn() },
        writable: true,
        configurable: true,
      });

      handleTransformEvent(
        'SCENE_EXPORTED',
        { json: '{"entities":[]}', name: 'MyScene' },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(mockSetItem).toHaveBeenCalledWith('forge:autosave', '{"entities":[]}');
      expect(useEditorStore.setState).toHaveBeenCalledWith({ sceneModified: false });

      Object.defineProperty(globalThis, 'localStorage', {
        value: origLocalStorage,
        writable: true,
        configurable: true,
      });
    });

    it('resets sceneModified to false after export', () => {
      vi.mocked(useEditorStore.getState).mockReturnValue({ ...actions, autoSaveEnabled: false } as unknown as StoreState);

      const payload = { json: '{"entities":[]}', name: 'MyScene' };

      handleTransformEvent(
        'SCENE_EXPORTED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(useEditorStore.setState).toHaveBeenCalledWith({ sceneModified: false });
    });

    it('saves to localStorage when autoSaveEnabled is true', () => {
      vi.mocked(useEditorStore.getState).mockReturnValue({ ...actions, autoSaveEnabled: true } as unknown as StoreState);
      const mockSetItem = vi.fn();
      const origLocalStorage = globalThis.localStorage;
      Object.defineProperty(globalThis, 'localStorage', {
        value: { ...origLocalStorage, setItem: mockSetItem, getItem: vi.fn(), removeItem: vi.fn() },
        writable: true,
        configurable: true,
      });

      const payload = { json: '{"entities":[]}', name: 'TestScene' };

      const result = handleTransformEvent(
        'SCENE_EXPORTED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(mockSetItem).toHaveBeenCalledWith('forge:autosave', '{"entities":[]}');
      expect(mockSetItem).toHaveBeenCalledWith('forge:autosave:name', 'TestScene');
      expect(mockSetItem).toHaveBeenCalledWith('forge:autosave:time', expect.any(String));

      Object.defineProperty(globalThis, 'localStorage', {
        value: origLocalStorage,
        writable: true,
        configurable: true,
      });
    });

    it('handles localStorage quota exceeded gracefully', () => {
      vi.mocked(useEditorStore.getState).mockReturnValue({ ...actions, autoSaveEnabled: true } as unknown as StoreState);
      const origLocalStorage = globalThis.localStorage;
      Object.defineProperty(globalThis, 'localStorage', {
        value: {
          ...origLocalStorage,
          setItem: () => { throw new Error('QuotaExceededError'); },
          getItem: vi.fn(),
          removeItem: vi.fn(),
        },
        writable: true,
        configurable: true,
      });
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const payload = { json: '{"entities":[]}', name: 'BigScene' };

      const result = handleTransformEvent(
        'SCENE_EXPORTED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(warnSpy).toHaveBeenCalledWith(
        '[AutoSave] localStorage write failed after eviction attempt.'
      );

      warnSpy.mockRestore();
      Object.defineProperty(globalThis, 'localStorage', {
        value: origLocalStorage,
        writable: true,
        configurable: true,
      });
    });

    it('does not save to localStorage when autoSaveEnabled is false', () => {
      vi.mocked(useEditorStore.getState).mockReturnValue({ ...actions, autoSaveEnabled: false } as unknown as StoreState);
      const mockSetItem = vi.fn();
      const origLocalStorage = globalThis.localStorage;
      Object.defineProperty(globalThis, 'localStorage', {
        value: { ...origLocalStorage, setItem: mockSetItem, getItem: vi.fn(), removeItem: vi.fn() },
        writable: true,
        configurable: true,
      });

      const payload = { json: '{"entities":[]}', name: 'TestScene' };

      handleTransformEvent(
        'SCENE_EXPORTED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(mockSetItem).not.toHaveBeenCalled();

      Object.defineProperty(globalThis, 'localStorage', {
        value: origLocalStorage,
        writable: true,
        configurable: true,
      });
    });

    // scene.FR-1 N1: linked prefab instances live in the prefab store, not the
    // ECS, so the engine's raw export knows nothing about them. This is the
    // single choke point every persistence consumer (autosave, panic
    // recovery, and every `forge:scene-exported` DOM listener) goes through —
    // folding here, once, means recovering ANY of them keeps the instances.
    describe('prefab-instance fold (scene.FR-1 N1)', () => {
      beforeEach(() => {
        vi.mocked(useEditorStore.getState).mockReturnValue({ ...actions, autoSaveEnabled: false } as unknown as StoreState);
      });

      it('folds the live registry into the JSON every downstream consumer receives', () => {
        savePrefabInstancesToStorage([{ instanceId: 'pfi_1', prefabId: 'src', overrides: { name: 'X' } }]);
        const dispatchSpy = vi.spyOn(window, 'dispatchEvent');

        handleTransformEvent(
          'SCENE_EXPORTED',
          { json: '{"formatVersion":1,"sceneName":"S","entities":[]}', name: 'S' },
          mockSetGet.set,
          mockSetGet.get
        );

        const call = dispatchSpy.mock.calls.find((c) => (c[0] as CustomEvent).type === 'forge:scene-exported');
        const detail = (call?.[0] as CustomEvent).detail as { json: string };
        const parsed = JSON.parse(detail.json);
        expect(parsed.prefabInstances).toEqual([{ instanceId: 'pfi_1', prefabId: 'src', overrides: { name: 'X' } }]);

        dispatchSpy.mockRestore();
      });

      it('leaves the JSON untouched when the registry is empty', () => {
        savePrefabInstancesToStorage([]);
        const dispatchSpy = vi.spyOn(window, 'dispatchEvent');
        const rawJson = '{"formatVersion":1,"sceneName":"S","entities":[]}';

        handleTransformEvent('SCENE_EXPORTED', { json: rawJson, name: 'S' }, mockSetGet.set, mockSetGet.get);

        const call = dispatchSpy.mock.calls.find((c) => (c[0] as CustomEvent).type === 'forge:scene-exported');
        expect((call?.[0] as CustomEvent).detail).toMatchObject({ json: rawJson });

        dispatchSpy.mockRestore();
      });

      it('embeds the transitive prefab DEFINITIONS the instances link to (portability)', () => {
        const source = savePrefab('Source', 'cat', '', {
          entityType: 'cube', name: 'Source', transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
        });
        savePrefabInstancesToStorage([{ instanceId: 'pfi_1', prefabId: source.id, overrides: {} }]);
        const dispatchSpy = vi.spyOn(window, 'dispatchEvent');

        handleTransformEvent(
          'SCENE_EXPORTED',
          { json: '{"formatVersion":1,"sceneName":"S","entities":[]}', name: 'S' },
          mockSetGet.set,
          mockSetGet.get
        );

        const call = dispatchSpy.mock.calls.find((c) => (c[0] as CustomEvent).type === 'forge:scene-exported');
        const parsed = JSON.parse((call?.[0] as CustomEvent).detail.json);
        expect(parsed.prefabDefinitions).toHaveLength(1);
        expect(parsed.prefabDefinitions[0].id).toBe(source.id);

        dispatchSpy.mockRestore();
      });

      it('prefers the registry STAGED at request time over the live one (race fix)', () => {
        // The user requested this export while instance A was active, then
        // (before the answer arrived) loaded a different scene, overwriting
        // the LIVE registry with instance B. The fold must reflect A.
        stagePrefabInstancesForExport('req-race', [{ instanceId: 'pfi_A', prefabId: 'a', overrides: {} }]);
        savePrefabInstancesToStorage([{ instanceId: 'pfi_B', prefabId: 'b', overrides: {} }]);
        const dispatchSpy = vi.spyOn(window, 'dispatchEvent');

        handleTransformEvent(
          'SCENE_EXPORTED',
          { json: '{"formatVersion":1,"sceneName":"S","entities":[]}', name: 'S', requestId: 'req-race' },
          mockSetGet.set,
          mockSetGet.get
        );

        const call = dispatchSpy.mock.calls.find((c) => (c[0] as CustomEvent).type === 'forge:scene-exported');
        const parsed = JSON.parse((call?.[0] as CustomEvent).detail.json);
        expect(parsed.prefabInstances).toEqual([{ instanceId: 'pfi_A', prefabId: 'a', overrides: {} }]);

        dispatchSpy.mockRestore();
      });

      it('falls back to the live registry for an uncorrelated export (nothing staged)', () => {
        savePrefabInstancesToStorage([{ instanceId: 'pfi_live', prefabId: 'live', overrides: {} }]);
        const dispatchSpy = vi.spyOn(window, 'dispatchEvent');

        handleTransformEvent(
          'SCENE_EXPORTED',
          { json: '{"formatVersion":1,"sceneName":"S","entities":[]}', name: 'S' }, // no requestId
          mockSetGet.set,
          mockSetGet.get
        );

        const call = dispatchSpy.mock.calls.find((c) => (c[0] as CustomEvent).type === 'forge:scene-exported');
        const parsed = JSON.parse((call?.[0] as CustomEvent).detail.json);
        expect(parsed.prefabInstances).toEqual([{ instanceId: 'pfi_live', prefabId: 'live', overrides: {} }]);

        dispatchSpy.mockRestore();
      });

      it('take-once: a second export with the same requestId falls back to the live registry', () => {
        stagePrefabInstancesForExport('req-once', [{ instanceId: 'pfi_A', prefabId: 'a', overrides: {} }]);
        savePrefabInstancesToStorage([{ instanceId: 'pfi_B', prefabId: 'b', overrides: {} }]);

        handleTransformEvent(
          'SCENE_EXPORTED',
          { json: '{"formatVersion":1,"sceneName":"S","entities":[]}', name: 'S', requestId: 'req-once' },
          mockSetGet.set,
          mockSetGet.get
        );

        const dispatchSpy = vi.spyOn(window, 'dispatchEvent');
        handleTransformEvent(
          'SCENE_EXPORTED',
          { json: '{"formatVersion":1,"sceneName":"S","entities":[]}', name: 'S', requestId: 'req-once' },
          mockSetGet.set,
          mockSetGet.get
        );
        const call = dispatchSpy.mock.calls.find((c) => (c[0] as CustomEvent).type === 'forge:scene-exported');
        const parsed = JSON.parse((call?.[0] as CustomEvent).detail.json);
        expect(parsed.prefabInstances).toEqual([{ instanceId: 'pfi_B', prefabId: 'b', overrides: {} }]);

        dispatchSpy.mockRestore();
      });
    });

    // #9998: the completion mode is frontend-only, so the engine export never
    // carries it. This handler is the one choke point every persistence
    // consumer reads — the `.forge` download and the cloud PUT (both
    // `forge:scene-exported` listeners), localStorage autosave, the IndexedDB
    // cache and the panic backup — so the fold happens here, once.
    describe('completion-mode fold (#9998)', () => {
      const RAW = '{"formatVersion":3,"sceneName":"S","entities":[]}';

      function exportWith(completionMode: string | undefined, requestId?: string) {
        savePrefabInstancesToStorage([]);
        vi.mocked(useEditorStore.getState).mockReturnValue({
          ...actions,
          autoSaveEnabled: true,
          sceneGraph: { nodes: {}, rootIds: [], completionMode },
        } as unknown as StoreState);
        const dispatchSpy = vi.spyOn(window, 'dispatchEvent');
        const cacheWrite = vi.spyOn(autoSave, 'keepRecoveryCopy');
        try {
          handleTransformEvent('SCENE_EXPORTED', { json: RAW, name: 'S', requestId }, mockSetGet.set, mockSetGet.get);
          const call = dispatchSpy.mock.calls.find((c) => (c[0] as CustomEvent).type === SCENE_EXPORTED_EVENT);
          return {
            detailJson: ((call?.[0] as CustomEvent).detail as { json: string }).json,
            cachedJson: cacheWrite.mock.calls[0]?.[0],
          };
        } finally {
          dispatchSpy.mockRestore();
          cacheWrite.mockRestore();
        }
      }

      afterEach(() => {
        localStorage.clear();
        sessionStorage.clear();
      });

      it.each(['win', 'endless', 'sandbox', 'narrative'])(
        'writes the live %s mode into every consumer of the export',
        (mode) => {
          const { detailJson, cachedJson } = exportWith(mode);

          expect(JSON.parse(detailJson).completionMode).toBe(mode);
          expect(JSON.parse(cachedJson ?? '{}').completionMode).toBe(mode);
          expect(JSON.parse(localStorage.getItem('forge:autosave') ?? '{}').completionMode).toBe(mode);
          expect(JSON.parse(sessionStorage.getItem('forge:scene-last-json') ?? '{}').completionMode).toBe(mode);
        },
      );

      it('leaves a scene whose mode was never chosen byte-identical (legacy resave)', () => {
        const { detailJson } = exportWith(undefined);

        expect(detailJson).toBe(RAW);
        expect(localStorage.getItem('forge:autosave')).toBe(RAW);
      });

      it('does not touch a checkpoint read-back, which callers compare against the engine', () => {
        const { detailJson } = exportWith('sandbox', `${CHECKPOINT_EXPORT_PREFIX}read-1`);

        expect(detailJson).toBe(RAW);
      });
    });
  });

  describe('SCENE_LOADED', () => {
    beforeEach(() => {
      clearStagedSceneAudio();
      takeStagedSceneCompletionMode();
    });

    it('notifies checkpoint recovery only after scene metadata and audio are adopted', () => {
      stageSceneAudio(JSON.stringify({
        entities: [{ entityId: 'speaker', audioData: { assetId: 'incoming-audio', bus: 'music' } }],
      }));
      const receive = vi.fn(() => ({
        stateWrites: [...vi.mocked(useEditorStore.setState).mock.calls],
        audioReset: vi.mocked(resetEntityAudioGraphForScene).mock.calls.length,
      }));
      window.addEventListener(SCENE_LOADED_EVENT, receive);
      try {
        expect(handleTransformEvent('SCENE_LOADED', { name: 'Confirmed scene' }, mockSetGet.set, mockSetGet.get)).toBe(true);
        expect(receive).toHaveBeenCalledTimes(1);
        expect(receive.mock.results[0].value).toEqual({
          stateWrites: [[expect.objectContaining({
            sceneName: 'Confirmed scene',
            sceneModified: false,
            entityAudio: { speaker: expect.objectContaining({ assetId: 'incoming-audio', bus: 'music' }) },
          })]],
          audioReset: 1,
        });
      } finally {
        window.removeEventListener(SCENE_LOADED_EVENT, receive);
      }
    });

    it.each([
      ['load_scene', 'reject'], ['new_scene', 'reject'],
      ['load_scene', 'throw'], ['new_scene', 'throw'], ['load_scene', 'accept'],
    ] as const)('preserves delayed recovery audio after competing %s %s', async (command, failure) => {
      if (failure === 'accept') vi.useFakeTimers();
      const store = createSceneTestStore().store;
      let current = sceneFixture('Previous');
      let queued: typeof current | null = null;
      let rejectNext = false;
      setSceneDispatcher((name, payload) => {
        if (name === 'validate_scene') return { success: true };
        if (rejectNext && name === command && failure !== 'accept') {
          rejectNext = false;
          if (failure === 'throw') throw new Error('Transport refused');
          return { success: false, error: 'Refused' };
        }
        if (name === 'export_scene') {
          const { requestId } = payload as { requestId: string };
          queueMicrotask(() => handleTransformEvent('SCENE_EXPORTED', {
            json: JSON.stringify(current), name: current.metadata?.name, requestId,
          }, mockSetGet.set, mockSetGet.get));
        }
        if (name === 'load_scene') queued = JSON.parse((payload as { json: string }).json);
        return { success: true };
      });
      try {
        saveProjectScenes(projectFixture('Previous'));
        const project = projectFixture('Recovered audio');
        project.scenes[0].data!.entities.push({
          entityId: 'speaker', entityType: 'cube', name: 'Speaker', visible: true, parentId: null,
          transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
          audioData: { assetId: 'checkpoint-audio', bus: 'music', volume: 1, pitch: 1,
            loopAudio: false, spatial: false, maxDistance: 50, refDistance: 1, rolloffFactor: 1, autoplay: false },
        });
        const checkpoint = createCheckpoint(project).checkpoint;
        const recovery = store.getState().restoreCheckpoint(checkpoint.id);
        for (let i = 0; i < 10 && queued === null; i++) await Promise.resolve();
        expect(queued).not.toBeNull();
        rejectNext = true;
        const newer = structuredClone(project.scenes[0].data!);
        newer.metadata = { ...newer.metadata, name: 'Newer scene' };
        (newer.entities[0] as { audioData: { assetId: string } }).audioData.assetId = 'newer-audio';
        const compete = () => command === 'load_scene'
          ? store.getState().loadScene(JSON.stringify(failure === 'accept' ? newer : sceneFixture('Rejected')))
          : store.getState().newScene();
        if (failure === 'throw') expect(compete).toThrow('Transport refused');
        else compete();
        if (failure === 'accept') {
          // Recovery times out before the newer accepted scene finishes loading.
          await vi.advanceTimersByTimeAsync(10000);
          await expect(recovery).resolves.toBe(false);
        }
        current = queued!;
        handleTransformEvent('SCENE_LOADED', { name: current.metadata?.name }, mockSetGet.set, mockSetGet.get);
        if (failure !== 'accept') await expect(recovery).resolves.toBe(true);
        expect(useEditorStore.setState).toHaveBeenCalledWith(expect.objectContaining({
          entityAudio: { speaker: expect.objectContaining({ assetId: failure === 'accept' ? 'newer-audio' : 'checkpoint-audio', bus: 'music' }) },
        }));
      } finally {
        setSceneDispatcher(null);
        clearStagedSceneAudio();
        vi.useRealTimers();
      }
    });

    it.each(['missing checkpoint', 'capture rejected', 'load rejected'] as const)(
      'preserves a pending scene audio map when recovery fails with %s', async (failure) => {
        const store = createSceneTestStore().store;
        const incoming = sceneFixture('Pending scene');
        incoming.entities.push({
          entityId: 'speaker', entityType: 'cube', name: 'Speaker', visible: true, parentId: null,
          transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
          audioData: { assetId: 'pending-audio', bus: 'music', volume: 1, pitch: 1,
            loopAudio: false, spatial: false, maxDistance: 50, refDistance: 1, rolloffFactor: 1, autoplay: false },
        });
        let loads = 0;
        setSceneDispatcher((command, payload) => {
          if (command === 'validate_scene') return { success: true };
          if (command === 'load_scene') return { success: ++loads === 1 };
          if (command === 'export_scene') {
            if (failure === 'capture rejected') return { success: false };
            const { requestId } = payload as { requestId: string };
            queueMicrotask(() => handleTransformEvent('SCENE_EXPORTED', {
              json: JSON.stringify(incoming), name: 'Pending scene', requestId,
            }, mockSetGet.set, mockSetGet.get));
          }
          return { success: true };
        });
        try {
          const checkpoint = createCheckpoint(projectFixture('Rejected recovery')).checkpoint;
          expect(store.getState().loadScene(JSON.stringify(incoming))).toBe(true);
          await expect(store.getState().restoreCheckpoint(
            failure === 'missing checkpoint' ? 'missing-checkpoint' : checkpoint.id,
          )).resolves.toBe(false);
          handleTransformEvent('SCENE_LOADED', { name: 'Pending scene' }, mockSetGet.set, mockSetGet.get);
          expect(useEditorStore.setState).toHaveBeenCalledWith(expect.objectContaining({
            entityAudio: { speaker: expect.objectContaining({ assetId: 'pending-audio' }) },
          }));
        } finally {
          setSceneDispatcher(null);
          clearStagedSceneAudio();
        }
      },
    );

    it('resets scene state via setState', () => {
      const payload = { name: 'LoadedScene' };
      vi.mocked(useEditorStore.getState).mockReturnValue({ sceneLoadCount: 4, descriptionRevision: 17, cameraSceneAwaitingRequest: false } as unknown as ReturnType<typeof useEditorStore.getState>);

      const result = handleTransformEvent(
        'SCENE_LOADED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(useEditorStore.setState).toHaveBeenCalledWith({
        sceneName: 'LoadedScene',
        cameraScenePending: false,
        cameraSelectionReport: null,
        cameraSceneDescriptionFloor: 17,
        sceneLoadCount: 5,
        sceneModified: false,
        openSceneModified: false,
        primaryMaterial: null,
        primaryLight: null,
        primaryPhysics: null,
        physicsEnabled: false,
        primaryAnimation: null,
        // Nothing staged — a new_scene, or a load whose JSON declared no audio.
        // The outgoing scene's ids are meaningless either way.
        entityAudio: {},
        // completionMode gating (idea.FR-1.OP-04 / #9901): SCENE_LOADED is the
        // scene-replacement boundary, so it must clear a leftover mode rather
        // than let setFullGraph's preserve-across-rebuilds fallback carry the
        // OUTGOING scene's mode into the incoming one. Nothing was staged, so
        // the incoming scene is legacy `win` (#9998).
        sceneGraph: { completionMode: undefined },
        // The outgoing scene's mode edits are not undo steps in this one.
        completionModeHistory: { past: [], future: [] },
      });
    });

    // #9998: the incoming scene's own mode arrives through the same boundary
    // that clears the outgoing one — staged by `dispatchSceneLoad`/`newScene`,
    // taken here. Writing it any earlier would be wiped by this very handler.
    it.each(['win', 'endless', 'sandbox', 'narrative'] as const)(
      'adopts the %s mode the loading scene declared',
      (mode) => {
        vi.mocked(useEditorStore.getState).mockReturnValue({
          ...actions,
          sceneGraph: { nodes: {}, rootIds: [], completionMode: 'narrative' },
        } as unknown as StoreState);
        stageSceneCompletionMode(mode);

        handleTransformEvent('SCENE_LOADED', { name: 'Reopened' }, mockSetGet.set, mockSetGet.get);

        expect(vi.mocked(useEditorStore.setState).mock.calls[0][0]).toMatchObject({
          sceneGraph: { completionMode: mode },
          completionModeHistory: { past: [], future: [] },
        });
      },
    );

    it('does not hand the same staged mode to a second load', () => {
      stageSceneCompletionMode('sandbox');

      handleTransformEvent('SCENE_LOADED', { name: 'First' }, mockSetGet.set, mockSetGet.get);
      handleTransformEvent('SCENE_LOADED', { name: 'Second' }, mockSetGet.set, mockSetGet.get);

      expect(vi.mocked(useEditorStore.setState).mock.calls[0][0]).toMatchObject({ sceneGraph: { completionMode: 'sandbox' } });
      expect(vi.mocked(useEditorStore.setState).mock.calls[1][0]).toMatchObject({ sceneGraph: { completionMode: undefined } });
    });

    it('clears a leftover completionMode so the incoming scene starts from the legacy default', () => {
      vi.mocked(useEditorStore.getState).mockReturnValue({
        ...actions,
        sceneGraph: { nodes: {}, rootIds: [], completionMode: 'sandbox' },
      } as unknown as StoreState);

      handleTransformEvent('SCENE_LOADED', { name: 'NextScene' }, mockSetGet.set, mockSetGet.get);

      expect(vi.mocked(useEditorStore.setState).mock.calls[0][0]).toMatchObject({
        sceneGraph: { completionMode: undefined },
      });
    });

    it('adopts the audio the loading scene declared', () => {
      // The engine emits AUDIO_CHANGED only for the selected entity, so without
      // this the loaded scene reads as silent to the inspector, the
      // accessibility audit and the AI's scene context.
      stageSceneAudio(
        JSON.stringify({
          entities: [{ entityId: 'speaker', audioData: { assetId: 'a1', bus: 'music' } }],
        })
      );

      handleTransformEvent('SCENE_LOADED', { name: 'LoadedScene' }, mockSetGet.set, mockSetGet.get);

      expect(vi.mocked(useEditorStore.setState).mock.calls[0][0]).toMatchObject({
        entityAudio: { speaker: expect.objectContaining({ assetId: 'a1', bus: 'music' }) },
      });
    });

    it('does not hand the same scene audio to a second load', () => {
      stageSceneAudio(
        JSON.stringify({ entities: [{ entityId: 'speaker', audioData: { assetId: 'a1' } }] })
      );

      handleTransformEvent('SCENE_LOADED', { name: 'First' }, mockSetGet.set, mockSetGet.get);
      handleTransformEvent('SCENE_LOADED', { name: 'Second' }, mockSetGet.set, mockSetGet.get);

      expect(vi.mocked(useEditorStore.setState).mock.calls[1][0]).toMatchObject({
        entityAudio: {},
      });
    });
  });
});
