/**
 * `loadTemplate` — the honesty tests.
 *
 * This action used to be `console.warn('not yet implemented')` followed by a
 * resolved promise, and three surfaces built on top of it (the Template
 * Gallery, the `load_template` chat command, and the TEMPLATE_USED /
 * TEMPLATE_APPLIED analytics events) all reported success. Every case here
 * asserts on the store state or the dispatched command, never on the fact that
 * a mock was called — a mock-was-called assertion is exactly what let the stub
 * pass its own test suite.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createSceneTestStore, createFakeEngineDispatcher } from './sceneSliceTestStore';
import { setSceneDispatcher } from '../sceneSlice';
import {
  stageSceneAudio,
  takeStagedSceneAudio,
  clearStagedSceneAudio,
} from '@/lib/audio/sceneAudioManifest';
import { useMusicArrangementStore } from '@/lib/music/arrangementStore';
import { loadPrefabInstances, savePrefabInstancesToStorage } from '@/lib/prefabs/prefabStore';
import { stageSceneCompletionMode, takeStagedSceneCompletionMode } from '@/lib/scenes/sceneCompletionMode';
import { ENGINE_THREW_RELOAD_GUIDANCE } from '@/lib/scenes/engineDispatchThrew';

type Dispatcher = (command: string, payload: unknown) => { success: boolean; error?: string; threw?: true } | void;

function detachDispatcher() {
  setSceneDispatcher(null as unknown as Dispatcher);
}

/** A dispatcher that acknowledges the command but never applies it. */
function silentDispatcher() {
  return vi.fn<Dispatcher>(() => undefined);
}

describe('sceneSlice.loadTemplate', () => {
  let harness: ReturnType<typeof createSceneTestStore>;

  beforeEach(() => {
    harness = createSceneTestStore();
    clearStagedSceneAudio();
  });

  afterEach(() => {
    detachDispatcher();
    clearStagedSceneAudio();
  });

  describe('applying a real template', () => {
    it('invalidates recovery at dispatch after the asynchronous template read', async () => {
      const fakeEngine = createFakeEngineDispatcher(harness.store);
      let dispatchRevision = -1;
      setSceneDispatcher((command, payload) => {
        if (command === 'load_scene') dispatchRevision = harness.store.getState().sceneOperationRevision;
        return fakeEngine(command, payload);
      });
      const loading = harness.store.getState().loadTemplate('2d-platformer');
      // Recovery can start while the template module or data is being read.
      const recoveryRevision = harness.store.getState().sceneOperationRevision;
      const result = await loading;
      expect(result.success).toBe(true);
      expect(dispatchRevision).toBeGreaterThan(recoveryRevision);
    });

    it('puts the templates entities in sceneGraph before it resolves', async () => {
      const dispatch = createFakeEngineDispatcher(harness.store);
      setSceneDispatcher(dispatch);

      const result = await harness.store.getState().loadTemplate('2d-platformer');

      expect(result.success).toBe(true);
      const { sceneGraph, nodeCount } = harness.store.getState();
      expect(nodeCount).toBeGreaterThan(0);
      expect(Object.keys(sceneGraph.nodes)).toContain('player');
      // The engine keeps its camera.
      if (result.success) expect(nodeCount).toBe(result.entityCount + 1);
    });

    // #10058: a template never carries its own music arrangement, but a
    // freshly-loaded template used to leave whatever arrangement the
    // PREVIOUS scene had sitting in the store — stale tracks/clips that then
    // rode along into the template's next cloud save.
    it('clears a stale music arrangement left by the previous scene', async () => {
      const trackId = useMusicArrangementStore.getState().addTrack('Stale');
      useMusicArrangementStore.getState().addClip({ trackId, sourceUrl: 'x', sourceDurationSeconds: 10 });
      expect(useMusicArrangementStore.getState().arrangement.tracks).toHaveLength(1);

      setSceneDispatcher(createFakeEngineDispatcher(harness.store));
      const result = await harness.store.getState().loadTemplate('2d-platformer');

      expect(result.success).toBe(true);
      expect(useMusicArrangementStore.getState().arrangement.tracks).toHaveLength(0);
    });

    it('sends load_scene with JSON the engine can read, not the raw template data', async () => {
      const dispatch = createFakeEngineDispatcher(harness.store);
      setSceneDispatcher(dispatch);

      await harness.store.getState().loadTemplate('2d-platformer');

      const [command, payload] = dispatch.mock.calls[0];
      expect(command).toBe('load_scene');
      const scene = JSON.parse((payload as { json: string }).json);
      // The template's own spellings would fail serde and apply nothing.
      expect(scene.entities[0].transform).toHaveProperty('position');
      expect(scene.entities[0]).toHaveProperty('name');
      expect(scene.entities[0].entityType).toBe('sprite');
      // OMITTED, not emptied. `load_scene` assigns the file's map straight onto
      // the `InputMap` resource, so `{ actions: {}, preset: null }` — what this
      // used to assert — loaded every template into a scene where no key did
      // anything. Omitting it leaves `InputMap::default()`, which binds a
      // working keyboard (#9764).
      expect('inputBindings' in scene).toBe(false);
    });

    // The engine reports the name of the scene back, and a cloud save renames the project to it.
    it.each([
      ['keeps the name of the project that it is loaded into (#10150)', 'p1', 'Star Run'],
      ['brings its own name when no project is open', null, '3D Platformer'],
    ])('%s', async (_what, projectId, name) => {
      const { store } = createSceneTestStore();
      const dispatch = createFakeEngineDispatcher(store);
      setSceneDispatcher(dispatch);
      store.setState({ projectId, sceneName: 'Star Run' });
      await store.getState().loadTemplate('platformer');
      const load = dispatch.mock.calls.find(([command]) => command === 'load_scene');
      expect(JSON.parse((load?.[1] as { json: string }).json)).toMatchObject({ metadata: { name } });
    });

    it('attaches the templates scripts through the script slice', async () => {
      setSceneDispatcher(createFakeEngineDispatcher(harness.store));

      await harness.store.getState().loadTemplate('2d-platformer');

      // The engine re-emits SCRIPT_CHANGED only for the selected entity, so a
      // script that only rode inside the scene file would never reach
      // `allScripts` — the map the script worker runs in Play mode.
      const [entityId, source, enabled] = harness.setScript.mock.calls[0];
      expect(entityId).toBe('player');
      expect(typeof source).toBe('string');
      expect(source.length).toBeGreaterThan(0);
      expect(enabled).toBe(true);
    });

    it('attaches the templates game components through the game slice', async () => {
      setSceneDispatcher(createFakeEngineDispatcher(harness.store));

      await harness.store.getState().loadTemplate('2d-platformer');

      const applied = harness.addGameComponent.mock.calls.filter(([id]) => id === 'player');
      const types = applied.map(([, component]) => component.type);
      expect(types).toContain('characterController');
      expect(types).toContain('health');
      // Partial template data must arrive as a COMPLETE component, or the store
      // and the engine hold different numbers for the fields nobody wrote.
      const controller = applied.find(([, c]) => c.type === 'characterController')![1];
      expect(controller.characterController).toEqual({
        speed: 5,
        jumpHeight: 2,
        gravityScale: 1,
        canDoubleJump: false,
      });
    });

    /**
     * LOADING A TEMPLATE MUST NOT PICK A GENRE FOR THE CREATOR.
     *
     * This used to assert the opposite. Applying the template's `inputPreset`
     * replaced the scene's action map with one genre's handful of bindings, and
     * once presets became additive it got worse rather than better: `fps`
     * defines `move_forward` and `move_right` as AXES under the same names the
     * defaults use for digital actions, so merging it left `move_forward`
     * answering true for W *or* S while digital `move_backward` answered for S
     * alone. The shooter's `dz -= SPEED` and `dz += SPEED` then cancelled, and
     * backward movement was dead (#9764).
     *
     * A template needs nothing a preset provides: `inputActionConformance`
     * enforces that every action its scripts name is in the defaults, and a
     * template wanting one of its own declares it in `sceneData.inputBindings`.
     */
    it('does not apply a genre preset', async () => {
      setSceneDispatcher(createFakeEngineDispatcher(harness.store));

      await harness.store.getState().loadTemplate('2d-platformer');

      expect(harness.setInputPreset).not.toHaveBeenCalled();
    });

    it('reports the entities it had to drop and attaches nothing to them', async () => {
      setSceneDispatcher(createFakeEngineDispatcher(harness.store));

      const result = await harness.store.getState().loadTemplate('2d-platformer');

      // `Camera2d` has no EntityType variant; serde rejects an unknown variant
      // for the WHOLE file, so the entity is dropped rather than sent.
      expect(result.success && result.skippedEntityIds).toEqual(['camera']);
      expect(harness.store.getState().sceneGraph.nodes.camera).toBeUndefined();
      expect(harness.setScript.mock.calls.map(([id]) => id)).not.toContain('camera');
      expect(harness.addGameComponent.mock.calls.map(([id]) => id)).not.toContain('camera');
    });

    it('does not let an earlier scene\'s unclaimed audio follow the template in', async () => {
      // The stash is claimed by the NEXT SCENE_LOADED, whichever scene that is,
      // so a load that was armed and then refused would hand its sounds to this
      // template's entity ids. Staging the template's own (empty) audio is what
      // displaces it.
      stageSceneAudio(
        JSON.stringify({ entities: [{ entityId: 'ghost', audioData: { assetId: 'stale' } }] }),
      );
      setSceneDispatcher(createFakeEngineDispatcher(harness.store));

      await harness.store.getState().loadTemplate('2d-platformer');

      expect(takeStagedSceneAudio()).toEqual({});
    });

    it('does not let an earlier scene\'s unclaimed completion mode follow the template in (#9998)', async () => {
      // Same take-once handoff as the audio: a template file declares no mode,
      // so it opens as a legacy `win` game rather than inheriting a refused
      // load's `sandbox` — which would let it Play with no goal.
      stageSceneCompletionMode('sandbox');
      setSceneDispatcher(createFakeEngineDispatcher(harness.store));

      await harness.store.getState().loadTemplate('2d-platformer');

      expect(takeStagedSceneCompletionMode()).toBeUndefined();
    });

    it('puts a previous completion-mode staging back when the engine refuses the template (#9998)', async () => {
      stageSceneCompletionMode('narrative');
      setSceneDispatcher(vi.fn<Dispatcher>(() => ({ success: false, error: 'Scene JSON too large' })));

      await harness.store.getState().loadTemplate('2d-platformer');

      expect(takeStagedSceneCompletionMode()).toBe('narrative');
    });

    it('applies every shipped template', async () => {
      const { TEMPLATE_REGISTRY } = await import('@/data/templates');
      for (const entry of TEMPLATE_REGISTRY) {
        const local = createSceneTestStore();
        setSceneDispatcher(createFakeEngineDispatcher(local.store));
        const result = await local.store.getState().loadTemplate(entry.id);
        expect(result, `template ${entry.id}`).toMatchObject({ success: true });
        expect(local.store.getState().nodeCount, `template ${entry.id}`).toBeGreaterThan(0);
      }
    });
  });

  describe('failures are reported as failures', () => {
    it('refuses an unknown templateId without touching the scene', async () => {
      const dispatch = createFakeEngineDispatcher(harness.store);
      setSceneDispatcher(dispatch);

      const result = await harness.store.getState().loadTemplate('no-such-template');

      expect(result).toEqual({ success: false, error: 'Unknown template: no-such-template' });
      expect(dispatch).not.toHaveBeenCalled();
      expect(harness.store.getState().nodeCount).toBe(0);
    });

    it('refuses when no engine is attached', async () => {
      detachDispatcher();

      const result = await harness.store.getState().loadTemplate('2d-platformer');

      expect(result.success).toBe(false);
      expect(harness.store.getState().nodeCount).toBe(0);
    });

    it('surfaces an engine rejection verbatim and attaches nothing', async () => {
      setSceneDispatcher(
        vi.fn<Dispatcher>(() => ({ success: false, error: 'Scene JSON too large' })),
      );

      const result = await harness.store.getState().loadTemplate('2d-platformer');

      expect(result).toEqual({ success: false, error: 'Scene JSON too large' });
      expect(harness.setScript).not.toHaveBeenCalled();
      expect(harness.addGameComponent).not.toHaveBeenCalled();
      expect(harness.setInputPreset).not.toHaveBeenCalled();
      // A clean refusal leaves the OUTGOING scene on screen and intact, so it
      // locks nothing — the control for the thrown case below (#10202).
      expect(harness.store.getState().sceneLoadError).toBeNull();
    });

    // #10079 / #10202: a THROWN `load_scene` can leave the outgoing scene
    // despawned mid-apply, so saving must lock until reload — the lockout
    // `loadScene` and `newScene` set on their throw paths. This action never
    // set it. And the throw arrives two ways: a dispatcher that rethrows, or
    // the one the editor registers (`useEngineEvents`), which catches it and
    // answers `{ success: false, error, threw: true }`.
    it.each([
      ['rethrows', (): ReturnType<Dispatcher> => { throw new Error('JsValue("serialize failed")'); }],
      ['answers threw: true', (): ReturnType<Dispatcher> => ({ success: false, error: 'JsValue("serialize failed")', threw: true })],
    ])('locks saving with the ENGINE_LOAD_THREW reason and tells the user to reload when the dispatch throws (dispatcher %s)', async (_via, answer) => {
      const dispatch = vi.fn<Dispatcher>((command) => (command === 'load_scene' ? answer() : undefined));
      setSceneDispatcher(dispatch);

      const result = await harness.store.getState().loadTemplate('2d-platformer');

      expect(result).toEqual({ success: false, error: expect.stringContaining('JsValue("serialize failed")') });
      // The one reload sentence every surface imports (#10202 review, m6).
      expect(result).toEqual({ success: false, error: expect.stringContaining(ENGINE_THREW_RELOAD_GUIDANCE) });
      expect(harness.store.getState().sceneLoadError).toEqual({
        reason: expect.stringContaining('the engine failed while loading it'),
        at: expect.any(Number),
      });
      // The lockout is what it is for: saving now refuses to export.
      dispatch.mockClear();
      harness.store.getState().saveScene();
      expect(dispatch).not.toHaveBeenCalledWith('export_scene', expect.anything());
      expect(harness.setScript).not.toHaveBeenCalled();
      expect(harness.addGameComponent).not.toHaveBeenCalled();
    });

    it('refuses when the engine acknowledges the load but never applies it', async () => {
      // The live failure mode: `handle_load_scene` returns Ok for any string and
      // `apply_scene_load` returns SILENTLY when serde rejects the payload, so a
      // resolved dispatch proves nothing on its own.
      const dispatch = silentDispatcher();
      setSceneDispatcher(dispatch);

      const result = await harness.store.getState().loadTemplate('2d-platformer', { timeoutMs: 20 });

      expect(result.success).toBe(false);
      expect(dispatch).toHaveBeenCalledWith('load_scene', expect.anything());
      expect(harness.store.getState().nodeCount).toBe(0);
      expect(harness.setScript).not.toHaveBeenCalled();
      expect(harness.setInputPreset).not.toHaveBeenCalled();
    });

    it('does not mistake a scene that was already populated for a successful apply', async () => {
      harness.store.setState({
        sceneGraph: {
          nodes: {
            stale: { entityId: 'stale', name: 'Stale', parentId: null, children: [], visible: true, components: [] },
          },
          rootIds: ['stale'],
        },
        nodeCount: 1,
      });
      setSceneDispatcher(silentDispatcher());

      const result = await harness.store.getState().loadTemplate('2d-platformer', { timeoutMs: 20 });

      expect(result.success).toBe(false);
    });
  });

  // scene.FR-1 N1 (Sentry): `loadTemplate` used to dispatch `load_scene`
  // directly, bypassing the prefab-instance registry entirely — the OUTGOING
  // scene's linked instances rode along into the template, and an autosave
  // afterward folded them into the template's scene data as ghost references.
  describe('prefab-instance registry (scene.FR-1 N1)', () => {
    const STALE = [{ instanceId: 'pfi_stale', prefabId: 'stale_source', overrides: {} }];

    it('clears the registry when a template loads successfully', async () => {
      savePrefabInstancesToStorage(STALE);
      setSceneDispatcher(createFakeEngineDispatcher(harness.store));

      const result = await harness.store.getState().loadTemplate('2d-platformer');

      expect(result.success).toBe(true);
      expect(loadPrefabInstances()).toEqual([]);
    });

    it('restores the previous registry when the engine rejects the load', async () => {
      savePrefabInstancesToStorage(STALE);
      setSceneDispatcher(vi.fn<Dispatcher>(() => ({ success: false, error: 'Scene JSON too large' })));

      const result = await harness.store.getState().loadTemplate('2d-platformer');

      expect(result.success).toBe(false);
      expect(loadPrefabInstances()).toEqual(STALE);
    });

    it('retains the accepted template registry when application is still unconfirmed', async () => {
      savePrefabInstancesToStorage(STALE);
      setSceneDispatcher(silentDispatcher());

      const result = await harness.store.getState().loadTemplate('2d-platformer', { timeoutMs: 20 });

      expect(result).toMatchObject({ success: false, error: expect.stringContaining('may appear without its scripts or gameplay setup') });
      expect(loadPrefabInstances()).toEqual([]);
    });
  });
});
