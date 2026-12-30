// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockSetGet, createMockActions, type StoreState } from './eventTestUtils';

// Mock the editor store module
vi.mock('@/stores/editorStore', () => ({
  useEditorStore: {
    getState: vi.fn(),
    setState: vi.fn(),
    subscribe: vi.fn(),
  },
}));

// Mock the audio manager (used by AUDIO_BUSES_CHANGED and AUDIO_PLAYBACK)
vi.mock('@/lib/audio/audioManager', () => ({
  audioManager: {
    applyBusConfig: vi.fn(),
    play: vi.fn(),
    stop: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    setVolume: vi.fn(),
    setPitch: vi.fn(),
  },
}));

// Mock the Web Audio graph — these tests cover what the event writes to the
// store, and the graph has its own suite.
vi.mock('@/lib/audio/entityAudioGraph', () => ({
  syncEntityAudioInstance: vi.fn(),
  ingestImportedAudioAsset: vi.fn(async () => true),
  takeAudioImport: vi.fn(),
  forgetImportedAudioAsset: vi.fn(),
}));

vi.mock('@/lib/toast', () => ({ showPersistentError: vi.fn() }));

vi.mock('@/lib/assets/projectAssets', () => ({ assetPresent: vi.fn(), forgetAsset: vi.fn(), restoreFailed: vi.fn() }));

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assetPresent, restoreFailed } from '@/lib/assets/projectAssets';
import { useEditorStore } from '@/stores/editorStore';
import {
  syncEntityAudioInstance,
  ingestImportedAudioAsset,
  forgetImportedAudioAsset,
  takeAudioImport,
} from '@/lib/audio/entityAudioGraph';
import { place } from '@/lib/engine/placement';
import { showPersistentError } from '@/lib/toast';
import { handleAudioEvent } from '../audioEvents';

describe('handleAudioEvent', () => {
  let actions: ReturnType<typeof createMockActions>;
  let mockSetGet: ReturnType<typeof createMockSetGet>;

  beforeEach(() => {
    vi.clearAllMocks();
    actions = createMockActions();
    mockSetGet = createMockSetGet();
    vi.mocked(useEditorStore.getState).mockReturnValue(actions as unknown as StoreState);
  });

  it('returns false for unknown event types', () => {
    const result = handleAudioEvent(
      'UNKNOWN_EVENT',
      {},
      mockSetGet.set,
      mockSetGet.get
    );
    expect(result).toBe(false);
  });

  // Every payload below is the shape `engine/src/bridge/events.rs` actually
  // emits: `ScriptPayload { entity_id, script }` and `AudioPayload { entity_id,
  // audio }`, neither of which carries `#[serde(flatten)]`, so the component
  // arrives NESTED under its own key. These tests used to send the fields flat
  // and passed against a handler that read them flat — two halves of the same
  // wrong assumption, agreeing with each other while production wrote an empty
  // component for every field. Assertions are `toEqual` on the full object
  // rather than `objectContaining`, because the payload IS the behaviour here:
  // `objectContaining` is blind to an invented field sitting alongside.
  describe('SCRIPT_CHANGED', () => {
    it('records the nested script under the entity the engine named', () => {
      const result = handleAudioEvent(
        'SCRIPT_CHANGED',
        {
          entityId: 'entity-1',
          script: { source: 'forge.log("hello");', enabled: true, template: 'basic' },
        },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setEntityScript).toHaveBeenCalledWith('entity-1', {
        source: 'forge.log("hello");',
        enabled: true,
        template: 'basic',
      });
    });

    it('handles null template', () => {
      const result = handleAudioEvent(
        'SCRIPT_CHANGED',
        {
          entityId: 'entity-2',
          script: { source: '// custom script', enabled: false, template: null },
        },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setEntityScript).toHaveBeenCalledWith('entity-2', {
        source: '// custom script',
        enabled: false,
        template: null,
      });
    });

    it('fills defaults for a partially-populated script', () => {
      handleAudioEvent(
        'SCRIPT_CHANGED',
        { entityId: 'entity-3', script: { source: 'x' } },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(actions.setEntityScript).toHaveBeenCalledWith('entity-3', {
        source: 'x',
        enabled: false,
        template: null,
      });
    });

    it('clears the script when the engine omits the component', () => {
      // The engine omits the key entirely rather than sending an empty object,
      // which is how a removed script reaches JS.
      handleAudioEvent('SCRIPT_CHANGED', { entityId: 'entity-4' }, mockSetGet.set, mockSetGet.get);

      expect(actions.setEntityScript).toHaveBeenCalledWith('entity-4', null);
    });

    it('keeps each entity under its own key', () => {
      handleAudioEvent(
        'SCRIPT_CHANGED',
        { entityId: 'ent-a', script: { source: 'a' } },
        mockSetGet.set,
        mockSetGet.get
      );
      handleAudioEvent(
        'SCRIPT_CHANGED',
        { entityId: 'ent-b', script: { source: 'b' } },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(actions.setEntityScript).toHaveBeenNthCalledWith(1, 'ent-a', { source: 'a', enabled: false, template: null });
      expect(actions.setEntityScript).toHaveBeenNthCalledWith(2, 'ent-b', { source: 'b', enabled: false, template: null });
    });
  });

  describe('AUDIO_CHANGED', () => {
    /** Every field the handler defaults, for entities that supply none of them. */
    const DEFAULTS = {
      volume: 1.0,
      pitch: 1.0,
      loopAudio: false,
      spatial: false,
      maxDistance: 50,
      refDistance: 1,
      rolloffFactor: 1,
      autoplay: false,
      bus: 'sfx',
    };

    it('records the nested component and rebuilds the graph for that entity', () => {
      const audio = {
        assetId: 'sound-asset-1',
        volume: 0.8,
        pitch: 1.2,
        loopAudio: true,
        spatial: true,
        maxDistance: 100,
        refDistance: 2,
        rolloffFactor: 1.5,
        autoplay: true,
        bus: 'music',
      };

      const result = handleAudioEvent(
        'AUDIO_CHANGED',
        { entityId: 'entity-audio-1', audio },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setEntityAudio).toHaveBeenCalledWith('entity-audio-1', audio);
      // The engine emits this for whichever entity changed, so the Web Audio
      // node is rebuilt for that entity rather than for the selected one.
      expect(vi.mocked(syncEntityAudioInstance)).toHaveBeenCalledWith('entity-audio-1', audio);
    });

    it('fills in defaults for missing optional fields', () => {
      const result = handleAudioEvent(
        'AUDIO_CHANGED',
        { entityId: 'entity-audio-2', audio: { assetId: 'sound-asset-2' } },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setEntityAudio).toHaveBeenCalledWith('entity-audio-2', {
        assetId: 'sound-asset-2',
        ...DEFAULTS,
      });
    });

    it('handles a component with no asset assigned yet', () => {
      const result = handleAudioEvent(
        'AUDIO_CHANGED',
        { entityId: 'entity-audio-3', audio: { assetId: null } },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setEntityAudio).toHaveBeenCalledWith('entity-audio-3', {
        assetId: null,
        ...DEFAULTS,
      });
    });

    it('clears audio when the engine omits the component', () => {
      const result = handleAudioEvent(
        'AUDIO_CHANGED',
        { entityId: 'entity-audio-4' },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setEntityAudio).toHaveBeenCalledWith('entity-audio-4', null);
      expect(vi.mocked(syncEntityAudioInstance)).toHaveBeenCalledWith('entity-audio-4', null);
    });

    it('does not read the fields flat off the payload', () => {
      // The regression this whole describe exists for. A flat payload carries no
      // `audio` key, so the only correct reading of it is "no component" — if
      // the handler ever goes back to reading flat, this stores a populated
      // component instead of `null` and the test fails.
      handleAudioEvent(
        'AUDIO_CHANGED',
        { entityId: 'entity-audio-5', assetId: 'flat-asset', volume: 0.25 },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(actions.setEntityAudio).toHaveBeenCalledWith('entity-audio-5', null);
    });

    it('keeps each entity under its own key', () => {
      // A single stored component meant the second event overwrote the first,
      // so a scene with two sound sources kept only the latest.
      handleAudioEvent('AUDIO_CHANGED', { entityId: 'ent-a', audio: { assetId: 'a' } }, mockSetGet.set, mockSetGet.get);
      handleAudioEvent('AUDIO_CHANGED', { entityId: 'ent-b', audio: { assetId: 'b' } }, mockSetGet.set, mockSetGet.get);

      expect(actions.setEntityAudio).toHaveBeenNthCalledWith(1, 'ent-a', { assetId: 'a', ...DEFAULTS });
      expect(actions.setEntityAudio).toHaveBeenNthCalledWith(2, 'ent-b', { assetId: 'b', ...DEFAULTS });
    });
  });

  describe('REVERB_ZONE_CHANGED', () => {
    it('routes to the state-only action, never the dispatching one', () => {
      // `setReverbZone` sends `set_reverb_zone` + `toggle_reverb_zone` at the
      // engine, and this handler runs *because* the engine just applied a
      // command — so routing there is an unbounded ping-pong that also floods
      // the history stack with one entry per frame.
      handleAudioEvent(
        'REVERB_ZONE_CHANGED',
        {
          entityId: 'reverb-0',
          enabled: true,
          shape: { type: 'sphere' as const, radius: 4 },
          preset: 'cave',
          wetMix: 0.9,
          decayTime: 4,
          preDelay: 0.05,
          blendRadius: 2,
          priority: 0,
        },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(actions.applyReverbZoneFromEngine).toHaveBeenCalledTimes(1);
      expect(actions.setReverbZone).not.toHaveBeenCalled();
      expect(actions.updateReverbZone).not.toHaveBeenCalled();
    });

    it('handles sphere shape reverb zone', () => {
      const payload = {
        entityId: 'reverb-1',
        enabled: true,
        shape: { type: 'sphere' as const, radius: 10 },
        preset: 'large_hall',
        wetMix: 0.6,
        decayTime: 2.5,
        preDelay: 0.02,
        blendRadius: 3,
        priority: 5,
      };

      const result = handleAudioEvent(
        'REVERB_ZONE_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.applyReverbZoneFromEngine).toHaveBeenCalledWith(
        'reverb-1',
        {
          shape: { type: 'sphere', radius: 10 },
          preset: 'large_hall',
          wetMix: 0.6,
          decayTime: 2.5,
          preDelay: 0.02,
          blendRadius: 3,
          priority: 5,
        },
        true
      );
    });

    it('handles box shape reverb zone', () => {
      const payload = {
        entityId: 'reverb-2',
        enabled: false,
        shape: { type: 'box' as const, size: [20, 10, 15] },
        preset: 'small_room',
        wetMix: 0.3,
        decayTime: 0.8,
        preDelay: 0.01,
        blendRadius: 1,
        priority: 2,
      };

      const result = handleAudioEvent(
        'REVERB_ZONE_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.applyReverbZoneFromEngine).toHaveBeenCalledWith(
        'reverb-2',
        {
          shape: { type: 'box', size: [20, 10, 15] },
          preset: 'small_room',
          wetMix: 0.3,
          decayTime: 0.8,
          preDelay: 0.01,
          blendRadius: 1,
          priority: 2,
        },
        false
      );
    });

    it('defaults sphere radius to 5 when not provided', () => {
      const payload = {
        entityId: 'reverb-3',
        enabled: true,
        shape: { type: 'sphere' as const },
        preset: 'outdoor',
        wetMix: 0.2,
        decayTime: 1.0,
        preDelay: 0.0,
        blendRadius: 2,
        priority: 1,
      };

      const result = handleAudioEvent(
        'REVERB_ZONE_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.applyReverbZoneFromEngine).toHaveBeenCalledWith(
        'reverb-3',
        expect.objectContaining({
          shape: { type: 'sphere', radius: 5 },
        }),
        true
      );
    });

    it('defaults box size to [10,5,10] when not provided', () => {
      const payload = {
        entityId: 'reverb-4',
        enabled: true,
        shape: { type: 'box' as const },
        preset: 'cave',
        wetMix: 0.9,
        decayTime: 4.0,
        preDelay: 0.05,
        blendRadius: 5,
        priority: 10,
      };

      const result = handleAudioEvent(
        'REVERB_ZONE_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.applyReverbZoneFromEngine).toHaveBeenCalledWith(
        'reverb-4',
        expect.objectContaining({
          shape: { type: 'box', size: [10, 5, 10] },
        }),
        true
      );
    });
  });

  describe('REVERB_ZONE_REMOVED', () => {
    it('calls removeReverbZone with entityId', () => {
      const payload = { entityId: 'reverb-5' };

      const result = handleAudioEvent(
        'REVERB_ZONE_REMOVED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.applyReverbZoneRemovedFromEngine).toHaveBeenCalledWith('reverb-5');
      expect(actions.removeReverbZone).not.toHaveBeenCalled();
    });
  });

  describe('AUDIO_BUSES_CHANGED', () => {
    it('calls setAudioBuses with buses array', () => {
      const payload = {
        buses: [
          { name: 'master', volume: 1.0, mute: false },
          { name: 'sfx', volume: 0.8, mute: false },
          { name: 'music', volume: 0.5, mute: true },
        ],
      };

      const result = handleAudioEvent(
        'AUDIO_BUSES_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setAudioBuses).toHaveBeenCalledWith(payload.buses);
    });
  });

  describe('AUDIO_PLAYBACK', () => {
    it('applies transient overrides before playing', async () => {
      const payload = { entityId: 'entity-1', action: 'play', volume: 0.4, pitch: 1.5 };

      const result = handleAudioEvent(
        'AUDIO_PLAYBACK',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      const { audioManager } = await import('@/lib/audio/audioManager');
      await vi.waitFor(() => {
        expect(audioManager.setVolume).toHaveBeenCalledWith('entity-1', 0.4);
        expect(audioManager.setPitch).toHaveBeenCalledWith('entity-1', 1.5);
        expect(audioManager.play).toHaveBeenCalledWith('entity-1');
      });
    });

    it('resets omitted overrides from authored audio before playing', async () => {
      vi.mocked(useEditorStore.getState).mockReturnValue({
        ...actions,
        entityAudio: { 'entity-1': { volume: 0.7, pitch: 0.9 } },
      } as unknown as StoreState);

      handleAudioEvent(
        'AUDIO_PLAYBACK',
        { entityId: 'entity-1', action: 'play' },
        mockSetGet.set,
        mockSetGet.get,
      );

      const { audioManager } = await import('@/lib/audio/audioManager');
      await vi.waitFor(() => {
        expect(audioManager.setVolume).toHaveBeenCalledWith('entity-1', 0.7);
        expect(audioManager.setPitch).toHaveBeenCalledWith('entity-1', 0.9);
        expect(audioManager.play).toHaveBeenCalledWith('entity-1');
      });
    });

    it('returns true for stop action', () => {
      const payload = { entityId: 'entity-1', action: 'stop' };

      const result = handleAudioEvent(
        'AUDIO_PLAYBACK',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
    });

    it('returns true for pause action', () => {
      const payload = { entityId: 'entity-1', action: 'pause' };

      const result = handleAudioEvent(
        'AUDIO_PLAYBACK',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
    });

    it('returns true for resume action', () => {
      const payload = { entityId: 'entity-1', action: 'resume' };

      const result = handleAudioEvent(
        'AUDIO_PLAYBACK',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
    });
  });

  describe('INPUT_BINDINGS_CHANGED', () => {
    it('converts Rust InputMap format to InputBinding array and calls setInputBindings', () => {
      const payload = {
        actions: {
          move_forward: {
            name: 'move_forward',
            actionType: { type: 'Digital' },
            sources: [{ type: 'Key', value: 'KeyW' }],
            deadZone: 0.1,
          },
          jump: {
            name: 'jump',
            actionType: { type: 'Digital' },
            sources: [{ type: 'Key', value: 'Space' }],
            deadZone: 0.0,
          },
        },
        preset: 'fps',
      };

      const result = handleAudioEvent(
        'INPUT_BINDINGS_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setInputBindings).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            actionName: 'move_forward',
            actionType: 'digital',
            sources: ['KeyW'],
            deadZone: 0.1,
          }),
          expect.objectContaining({
            actionName: 'jump',
            actionType: 'digital',
            sources: ['Space'],
            deadZone: 0.0,
          }),
        ]),
        'fps',
        { 0: 'fps' }
      );
    });

    it('handles axis type with positive and negative keys', () => {
      const payload = {
        actions: {
          move_horizontal: {
            name: 'move_horizontal',
            actionType: {
              type: 'Axis',
              positive: [{ type: 'Key', value: 'KeyD' }],
              negative: [{ type: 'Key', value: 'KeyA' }],
            },
            sources: [],
            deadZone: 0.15,
          },
        },
        preset: null,
      };

      const result = handleAudioEvent(
        'INPUT_BINDINGS_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setInputBindings).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            actionName: 'move_horizontal',
            actionType: 'axis',
            positiveKeys: ['KeyD'],
            negativeKeys: ['KeyA'],
            deadZone: 0.15,
          }),
        ],
        null,
        { 0: null }
      );
    });

    // physics.FR-1.OP-04: the engine reports slots 1+ under `players`, each with
    // its own action map AND preset. Without the loop, `players` is ignored and
    // player 2's bindings never reach the store — the reverse of the coverage
    // scriptSlice already gives the dispatch direction.
    it('tags a second player slot from the `players` map and threads its preset', () => {
      const payload = {
        actions: {
          jump: {
            name: 'jump',
            actionType: { type: 'Digital' },
            sources: [{ type: 'Key', value: 'Space' }],
            deadZone: 0.0,
          },
        },
        preset: 'fps',
        players: {
          '1': {
            actions: {
              jump: {
                name: 'jump',
                actionType: { type: 'Digital' },
                sources: [{ type: 'Key', value: 'Numpad0' }],
                deadZone: 0.0,
              },
            },
            preset: 'platformer',
          },
        },
      };

      const result = handleAudioEvent(
        'INPUT_BINDINGS_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      const [bindings, preset, presetByPlayer] = vi.mocked(actions.setInputBindings).mock.calls[0];

      // Player 0's binding comes from the top-level `actions`...
      expect(bindings).toContainEqual(
        expect.objectContaining({ actionName: 'jump', sources: ['Space'], player: 0 }),
      );
      // ...and player 1's from the `players` map, tagged with the numeric slot.
      expect(bindings).toContainEqual(
        expect.objectContaining({ actionName: 'jump', sources: ['Numpad0'], player: 1 }),
      );
      expect(preset).toBe('fps');
      // Each slot's preset provenance survives, not just player 0's.
      expect(presetByPlayer).toEqual({ 0: 'fps', 1: 'platformer' });
    });
  });

  describe('ASSET_IMPORTED', () => {
    it('calls addAssetToRegistry with constructed asset metadata', () => {
      const payload = {
        assetId: 'asset-123',
        name: 'tree.glb',
        kind: 'gltf_model',
        fileSize: 1024000,
      };

      const result = handleAudioEvent(
        'ASSET_IMPORTED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.addAssetToRegistry).toHaveBeenCalledWith({
        id: 'asset-123',
        name: 'tree.glb',
        kind: 'gltf_model',
        fileSize: 1024000,
        source: { type: 'upload', filename: 'tree.glb' },
      });
    });

    it('handles texture asset type', () => {
      const payload = {
        assetId: 'tex-456',
        name: 'brick_diffuse.png',
        kind: 'texture',
        fileSize: 512000,
      };

      const result = handleAudioEvent(
        'ASSET_IMPORTED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.addAssetToRegistry).toHaveBeenCalledWith({
        id: 'tex-456',
        name: 'brick_diffuse.png',
        kind: 'texture',
        fileSize: 512000,
        source: { type: 'upload', filename: 'brick_diffuse.png' },
      });
    });

    it('hands an audio import to the graph with the id the engine minted', () => {
      // This event is the ONLY moment JS learns that id — the engine drops the
      // bytes and mints its own uuid — so the ingest call is the whole seam
      // between an imported clip and a clip that can be played.
      handleAudioEvent(
        'ASSET_IMPORTED',
        { assetId: 'audio-1', name: 'jump.wav', kind: 'audio', fileSize: 0 },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(vi.mocked(ingestImportedAudioAsset)).toHaveBeenCalledWith(
        'audio-1',
        'jump.wav',
        expect.any(Function)
      );
      // A getter, not a store import: a value-import of `@/stores/` from `lib/`
      // is the module edge that broke `next build` in PF-1118.
      const getter = vi.mocked(ingestImportedAudioAsset).mock.calls[0]![2];
      actions.entityAudio = { 'ent-1': { assetId: 'audio-1' } };
      expect(getter()).toEqual({ 'ent-1': { assetId: 'audio-1' } });
    });

    it('does not touch the audio graph for a non-audio import', () => {
      handleAudioEvent(
        'ASSET_IMPORTED',
        { assetId: 'tex-1', name: 'brick.png', kind: 'texture', fileSize: 1 },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(vi.mocked(ingestImportedAudioAsset)).not.toHaveBeenCalled();
    });
  });

  describe('what came of a sound that was imported (#10409)', () => {
    const send = (type: string, data: Record<string, unknown>) => handleAudioEvent(type, data, mockSetGet.set, mockSetGet.get);
    const imported = () => {
      let assetId = '';
      return { outcome: place((id) => { assetId = id; return { success: true }; }), assetId };
    };

    it.each([
      [true, { autoPlaced: true }],
      [false, { autoPlaced: false, placementError: 'the browser cannot play this sound' }],
    ])('is placed once the browser has decoded it: %s', async (playable, expected) => {
      const { outcome, assetId } = imported();
      vi.mocked(ingestImportedAudioAsset).mockResolvedValueOnce(playable);
      send('ASSET_IMPORTED', { assetId, name: 'hum.mp3', kind: 'audio', fileSize: 1 });
      expect(await outcome).toEqual(expected);
    });

    it('is not placed when the engine could not take it, and the person is told', async () => {
      const { outcome, assetId } = imported();
      send('ASSET_IMPORT_FAILED', { assetId, name: 'hum.mp3', kind: 'audio', reason: 'its data is not valid base64' });
      expect(await outcome).toEqual({ autoPlaced: false, placementError: 'its data is not valid base64' });
      expect(showPersistentError).toHaveBeenCalledExactlyOnceWith(
        '"hum.mp3" was not imported: its data is not valid base64', { id: 'import-failed:hum.mp3' },
      );
      // Otherwise the next sound of this name would play these bytes.
      expect(takeAudioImport).toHaveBeenCalledExactlyOnceWith('hum.mp3');
    });

    // The bridge runs in a browser only, so its source stands in for it.
    it.each([
      ['emit_asset_import_failed', 'ASSET_IMPORT_FAILED', ['assetId', 'name', 'kind', 'reason']],
      ['emit_model_shown', 'MODEL_SHOWN', ['assetId']],
      ['emit_texture_load_error', 'TEXTURE_LOAD_ERROR', ['assetId']],
    ])('%s sends what is read here', (emitter, event, keys) => {
      const source = readFileSync(join(process.cwd(), '../engine/src/bridge/events.rs'), 'utf8');
      const body = source.split(`pub fn ${emitter}(`)[1]?.split(/\r?\n\}/)[0] ?? '';
      expect(body).toMatch(new RegExp(`^ +emit_event\\("${event}"`, 'm'));
      for (const key of keys) expect(body).toContain(`"${key}":`);
    });
  });

  describe('files that the engine takes back', () => {
    it('are listened for under the names and fields that it sends', () => {
      const source = readFileSync(join(process.cwd(), '../engine/src/bridge/events.rs'), 'utf8');
      const emitter = source.split('pub fn emit_asset_restore_result(')[1]?.split('\n}\n')[0] ?? '';
      expect(emitter).toContain('emit_event("ASSET_RESTORED", &serde_json::json!({ "assetId": asset_id }))');
      expect(emitter.replace(/\s+/g, ' ')).toContain('"ASSET_RESTORE_FAILED", &serde_json::json!({ "assetId": asset_id, "reason": reason }),');
      const send = (type: string, data: Record<string, unknown>) => handleAudioEvent(type, data, mockSetGet.set, mockSetGet.get);
      expect(send('ASSET_RESTORED', { assetId: 'a' })).toBe(true);
      expect(assetPresent).toHaveBeenCalledExactlyOnceWith('a');
      expect(send('ASSET_RESTORE_FAILED', { assetId: 'b', reason: 'damaged' })).toBe(true);
      expect(restoreFailed).toHaveBeenCalledExactlyOnceWith('b', 'damaged');
    });
  });

  describe('ASSET_DELETED', () => {
    it('calls removeAssetFromRegistry with assetId', () => {
      const payload = { assetId: 'asset-789' };

      const result = handleAudioEvent(
        'ASSET_DELETED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.removeAssetFromRegistry).toHaveBeenCalledWith('asset-789');
    });

    it('drops the name alias so a reused name cannot resolve to a dead asset', () => {
      handleAudioEvent('ASSET_DELETED', { assetId: 'asset-789' }, mockSetGet.set, mockSetGet.get);

      expect(vi.mocked(forgetImportedAudioAsset)).toHaveBeenCalledWith('asset-789');
    });
  });

  describe('ASSET_LIST', () => {
    it('calls setAssetRegistry with assets record', () => {
      const assets = {
        'asset-1': { id: 'asset-1', name: 'model.glb', kind: 'gltf_model', fileSize: 500, source: { type: 'upload', filename: 'model.glb' } },
        'asset-2': { id: 'asset-2', name: 'tex.png', kind: 'texture', fileSize: 200, source: { type: 'upload', filename: 'tex.png' } },
      };
      const payload = { assets };

      const result = handleAudioEvent(
        'ASSET_LIST',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setAssetRegistry).toHaveBeenCalledWith(assets);
    });
  });
});
