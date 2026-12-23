import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createSliceStore, createMockDispatch } from './sliceTestTemplate';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAudioSlice, PERMANENT_BUSES, setAudioDispatcher, type AudioSlice } from '../audioSlice';
import type { AudioData, AudioBusDef, AudioEffectDef, ReverbZoneData } from '../types';
import { audioManager } from '@/lib/audio/audioManager';

// Snapshot map is declared at module scope for the mock factory, but cleared in beforeEach
// to prevent state leaking between tests.
const snapshots = new Map<string, { name: string; busStates: Record<string, { volume: number; muted: boolean }>; crossfadeDurationMs: number }>();

vi.mock('@/lib/audio/audioManager', () => {
  return {
    audioManager: {
      crossfade: vi.fn(),
      fadeIn: vi.fn(),
      fadeOut: vi.fn(),
      playOneShot: vi.fn(),
      addLayer: vi.fn(),
      removeLayer: vi.fn(),
      addDuckingRule: vi.fn(),
      saveSnapshot: vi.fn().mockImplementation((name: string, crossfadeDurationMs: number = 1000) => {
        const snap = {
          name,
          busStates: { master: { volume: 1.0, muted: false }, sfx: { volume: 1.0, muted: false }, music: { volume: 0.65, muted: false } },
          crossfadeDurationMs,
        };
        snapshots.set(name, snap);
        return snap;
      }),
      loadSnapshot: vi.fn().mockImplementation((name: string) => snapshots.has(name)),
      deleteSnapshot: vi.fn().mockImplementation((name: string) => snapshots.delete(name)),
      getSnapshot: vi.fn().mockImplementation((name: string) => snapshots.get(name)),
      listSnapshots: vi.fn().mockImplementation(() => Array.from(snapshots.keys())),
    },
  };
});

describe('audioSlice', () => {
  let store: ReturnType<typeof createSliceStore<AudioSlice>>;
  let mockDispatch: ReturnType<typeof createMockDispatch>;

  beforeEach(() => {
    snapshots.clear();
    mockDispatch = createMockDispatch();
    setAudioDispatcher(mockDispatch);
    store = createSliceStore(createAudioSlice);
  });

  afterEach(() => {
    setAudioDispatcher(null as unknown as (command: string, payload: unknown) => void);
  });

  describe('Initial state', () => {
    it('should have 5 default audio buses', () => {
      const state = store.getState();
      expect(state.audioBuses).toHaveLength(5);

      const busNames = state.audioBuses.map((bus) => bus.name);
      expect(busNames).toEqual(['master', 'sfx', 'music', 'ambient', 'voice']);
    });

    it('should have no entity audio', () => {
      const state = store.getState();
      expect(state.entityAudio).toEqual({});
    });

    it('should have empty reverb zones', () => {
      const state = store.getState();
      expect(state.reverbZones).toEqual({});
      expect(state.reverbZonesEnabled).toEqual({});
    });

    it('should have mixerPanelOpen false', () => {
      const state = store.getState();
      expect(state.mixerPanelOpen).toBe(false);
    });

    it('should have master bus with volume 1.0 and not muted/soloed', () => {
      const state = store.getState();
      const masterBus = state.audioBuses.find((bus) => bus.name === 'master');
      expect(masterBus).toEqual({
        name: 'master',
        volume: 1.0,
        muted: false,
        soloed: false,
        effects: [],
      });
    });
  });

  describe('Bus CRUD', () => {
    it('should create a new audio bus', () => {
      store.getState().createAudioBus('ui', 0.8);

      const state = store.getState();
      expect(state.audioBuses).toHaveLength(6);

      const uiBus = state.audioBuses.find((bus) => bus.name === 'ui');
      expect(uiBus).toEqual({
        name: 'ui',
        volume: 0.8,
        muted: false,
        soloed: false,
        effects: [],
      });
    });

    it('should create a bus with default volume 1.0 if not specified', () => {
      store.getState().createAudioBus('dialogue');

      const state = store.getState();
      const dialogueBus = state.audioBuses.find((bus) => bus.name === 'dialogue');
      expect(dialogueBus?.volume).toBe(1.0);
    });

    it('should delete an audio bus', () => {
      store.getState().deleteAudioBus('voice');

      const state = store.getState();
      expect(state.audioBuses).toHaveLength(4);

      const voiceBus = state.audioBuses.find((bus) => bus.name === 'voice');
      expect(voiceBus).toBeUndefined();
    });

    // #10627: the engine saves the mixer, so a change that stays in the browser is lost.
    it('sends every change to the engine and marks the scene as changed', () => {
      const { createAudioBus, setBusEffects, updateAudioBus, deleteAudioBus } = store.getState();
      const effects = [{ effectType: 'reverb', params: { wet: 0.5 }, enabled: true }];
      expect([
        createAudioBus('dialogue', 0.4), setBusEffects('dialogue', effects),
        updateAudioBus('music', { volume: 0.3 }), updateAudioBus('sfx', { volume: 7, soloed: true }), deleteAudioBus('voice'),
      ]).toEqual([true, true, true, true, true]);
      expect(mockDispatch.mock.calls).toEqual([
        ['create_audio_bus', { name: 'dialogue', volume: 0.4 }],
        ['set_bus_effects', { busName: 'dialogue', effects }],
        ['update_audio_bus', { busName: 'music', volume: 0.3 }],
        ['update_audio_bus', { busName: 'sfx', volume: 1, soloed: true }],
        ['delete_audio_bus', { busName: 'voice' }],
      ]);
      expect(store.getState()).toMatchObject({ sceneModified: true });
    });

    it.each<[string, (s: AudioSlice) => boolean]>([
      ['a second bus with the same name', (s) => s.createAudioBus('sfx')],
      ['a bus without a name', (s) => s.createAudioBus('')],
      ['a bus with a volume that is no number', (s) => s.createAudioBus('new', NaN)],
      ['deleting the master bus', (s) => s.deleteAudioBus('master')],
      ['deleting the sfx bus', (s) => s.deleteAudioBus('sfx')],
      ['deleting an unknown bus', (s) => s.deleteAudioBus('ghost')],
      ['changing an unknown bus', (s) => s.updateAudioBus('ghost', { muted: true })],
      ['a volume that is no number', (s) => s.updateAudioBus('sfx', { volume: NaN })],
      ['effects of an unknown bus', (s) => s.setBusEffects('ghost', [])],
      ['an effect parameter that is no number', (s) => s.setBusEffects('sfx', [{ effectType: 'delay', params: { time: Infinity }, enabled: true }])],
    ])('refuses %s, in the editor as in the engine', (_what, change) => {
      const before = store.getState().audioBuses;
      expect(change(store.getState())).toBe(false);
      expect(store.getState().audioBuses).toBe(before);
      expect(mockDispatch).not.toHaveBeenCalled();
    });

    it.each([['edit', true], ['play', undefined], ['paused', undefined]])('in %s mode, a change marks the scene as unsaved: %s', (engineMode, unsaved) => {
      store.setState({ engineMode } as Partial<AudioSlice>);
      store.getState().createAudioBus('new');
      store.getState().updateAudioBus('new', { muted: true });
      store.getState().setBusEffects('new', []);
      store.getState().deleteAudioBus('new');
      expect(mockDispatch).toHaveBeenCalledTimes(4);
      expect((store.getState() as { sceneModified?: boolean }).sceneModified).toBe(unsaved);
    });

    it('protects the same buses as the engine', () => {
      const engine = readFileSync(join(process.cwd(), '../engine/src/core/audio.rs'), 'utf8');
      const listed = /PERMANENT_BUSES: \[&str; \d+\] = \[([^\]]+)\]/.exec(engine)?.[1].match(/\w+/g);
      expect(listed).toEqual([...PERMANENT_BUSES]);
    });

    it('does not send back what the engine reports, as after a load', () => {
      store.getState().setAudioBuses([{ name: 'master', volume: 0.5, muted: false, soloed: false, effects: [] }]);
      expect(mockDispatch).not.toHaveBeenCalled();
      expect(store.getState()).not.toHaveProperty('sceneModified');
    });

    it('should update audio bus volume', () => {
      store.getState().updateAudioBus('music', { volume: 0.5 });

      const state = store.getState();
      const musicBus = state.audioBuses.find((bus) => bus.name === 'music');
      expect(musicBus?.volume).toBe(0.5);
    });

    it('should update audio bus muted state', () => {
      store.getState().updateAudioBus('sfx', { muted: true });

      const state = store.getState();
      const sfxBus = state.audioBuses.find((bus) => bus.name === 'sfx');
      expect(sfxBus?.muted).toBe(true);
    });

    it('should update audio bus soloed state', () => {
      store.getState().updateAudioBus('ambient', { soloed: true });

      const state = store.getState();
      const ambientBus = state.audioBuses.find((bus) => bus.name === 'ambient');
      expect(ambientBus?.soloed).toBe(true);
    });

    it('should update multiple bus properties at once', () => {
      store.getState().updateAudioBus('voice', { volume: 0.3, muted: true, soloed: false });

      const state = store.getState();
      const voiceBus = state.audioBuses.find((bus) => bus.name === 'voice');
      expect(voiceBus).toMatchObject({
        name: 'voice',
        volume: 0.3,
        muted: true,
        soloed: false,
      });
    });

    it('should set bus effects', () => {
      const effects: AudioEffectDef[] = [
        { effectType: 'reverb', params: { decay: 2.0, mix: 0.5 }, enabled: true },
        { effectType: 'eq', params: { low: 1.0, mid: 0.8, high: 1.2 }, enabled: true },
      ];

      store.getState().setBusEffects('music', effects);

      const state = store.getState();
      const musicBus = state.audioBuses.find((bus) => bus.name === 'music');
      expect(musicBus?.effects).toEqual(effects);
    });

    it('should replace entire audio buses array', () => {
      const newBuses: AudioBusDef[] = [
        { name: 'master', volume: 1.0, muted: false, soloed: false, effects: [] },
        { name: 'gameplay', volume: 0.9, muted: false, soloed: false, effects: [] },
      ];

      store.getState().setAudioBuses(newBuses);

      const state = store.getState();
      expect(state.audioBuses).toEqual(newBuses);
      expect(state.audioBuses).toHaveLength(2);
    });
  });

  describe('Mixer toggle', () => {
    it('should toggle mixer panel from false to true', () => {
      expect(store.getState().mixerPanelOpen).toBe(false);

      store.getState().toggleMixerPanel();

      expect(store.getState().mixerPanelOpen).toBe(true);
    });

    it('should toggle mixer panel from true to false', () => {
      store.getState().toggleMixerPanel(); // Open
      expect(store.getState().mixerPanelOpen).toBe(true);

      store.getState().toggleMixerPanel(); // Close

      expect(store.getState().mixerPanelOpen).toBe(false);
    });
  });

  describe('Entity audio', () => {
    it('should set entity audio', () => {
      const audioData: AudioData = {
        assetId: 'audio-1',
        volume: 0.8,
        pitch: 1.0,
        loopAudio: true,
        spatial: false,
        maxDistance: 50,
        refDistance: 1,
        rolloffFactor: 1,
        autoplay: false,
        bus: 'sfx',
      };

      store.getState().setEntityAudio('ent-1', audioData);

      const state = store.getState();
      expect(state.entityAudio).toEqual({ 'ent-1': audioData });
    });

    it('should keep one entity\'s audio when another entity reports its own', () => {
      // The store used to hold a single component, so whichever entity's
      // AUDIO_CHANGED arrived last was the only one anything could read — a
      // scene with two sound sources showed and played the wrong one.
      const first: AudioData = {
        assetId: 'audio-1',
        volume: 0.8,
        pitch: 1.0,
        loopAudio: true,
        spatial: false,
        maxDistance: 50,
        refDistance: 1,
        rolloffFactor: 1,
        autoplay: false,
        bus: 'sfx',
      };
      const second: AudioData = { ...first, assetId: 'audio-2', volume: 0.2, bus: 'music' };

      store.getState().setEntityAudio('ent-1', first);
      store.getState().setEntityAudio('ent-2', second);

      expect(store.getState().entityAudio).toEqual({ 'ent-1': first, 'ent-2': second });
    });

    it('should clear entity audio with null', () => {
      const audioData: AudioData = {
        assetId: 'audio-1',
        volume: 0.8,
        pitch: 1.0,
        loopAudio: true,
        spatial: false,
        maxDistance: 50,
        refDistance: 1,
        rolloffFactor: 1,
        autoplay: false,
        bus: 'sfx',
      };

      store.getState().setEntityAudio('ent-1', audioData);
      store.getState().setEntityAudio('ent-2', audioData);
      expect(store.getState().entityAudio['ent-1']).toEqual(audioData);

      // Clearing one entity leaves every other entity's audio in place.
      store.getState().setEntityAudio('ent-1', null);

      expect(store.getState().entityAudio).toEqual({ 'ent-2': audioData });
    });
  });

  describe('Reverb zones', () => {
    const reverbData: ReverbZoneData = {
      shape: { type: 'sphere', radius: 10.0 },
      preset: 'hall',
      wetMix: 0.5,
      decayTime: 2.5,
      preDelay: 20,
      blendRadius: 2.0,
      priority: 1,
    };

    // Full-payload `toEqual` on the whole call list, not `objectContaining` /
    // `toHaveBeenCalledWith`: the payload IS the behaviour here, and the bug
    // this replaces was an INVENTED key (`enabled` flattened onto
    // `set_reverb_zone`, which serde discards) plus a phantom command name. An
    // assertion blind to extra keys and extra calls cannot see either.
    it('should set reverb zone via two commands — config then enablement', () => {
      store.getState().setReverbZone('entity-1', reverbData, true);

      const state = store.getState();
      expect(state.reverbZones['entity-1']).toEqual(reverbData);
      expect(state.reverbZonesEnabled['entity-1']).toBe(true);

      expect(mockDispatch.mock.calls).toEqual([
        ['set_reverb_zone', { entityId: 'entity-1', ...reverbData }],
        ['toggle_reverb_zone', { entityId: 'entity-1', enabled: true }],
      ]);
    });

    it('should set reverb zone with enabled false', () => {
      store.getState().setReverbZone('entity-2', reverbData, false);

      const state = store.getState();
      expect(state.reverbZones['entity-2']).toEqual(reverbData);
      expect(state.reverbZonesEnabled['entity-2']).toBe(false);

      expect(mockDispatch.mock.calls).toEqual([
        ['set_reverb_zone', { entityId: 'entity-2', ...reverbData }],
        ['toggle_reverb_zone', { entityId: 'entity-2', enabled: false }],
      ]);
    });

    it('should update existing reverb zone via set_reverb_zone, leaving enablement alone', () => {
      store.getState().setReverbZone('entity-1', reverbData, true);
      mockDispatch.mockClear();

      const updatedData: ReverbZoneData = {
        ...reverbData,
        wetMix: 0.7,
        decayTime: 3.0,
      };

      store.getState().updateReverbZone('entity-1', updatedData);

      const state = store.getState();
      expect(state.reverbZones['entity-1']).toEqual(updatedData);
      // Still enabled, and no second command tried to change that.
      expect(state.reverbZonesEnabled['entity-1']).toBe(true);

      // `update_reverb_zone` has never had an engine dispatch arm — every zone
      // ever edited was dropped, silently, because dispatch returns void.
      expect(mockDispatch.mock.calls).toEqual([
        ['set_reverb_zone', { entityId: 'entity-1', ...updatedData }],
      ]);
    });

    it('should mirror an engine REVERB_ZONE_CHANGED without dispatching back', () => {
      store.getState().applyReverbZoneFromEngine('entity-9', reverbData, true);

      const state = store.getState();
      expect(state.reverbZones['entity-9']).toEqual(reverbData);
      expect(state.reverbZonesEnabled['entity-9']).toBe(true);

      // The engine emits this event *because* it just applied a command;
      // dispatching from here is an unbounded ping-pong that also floods history.
      expect(mockDispatch.mock.calls).toEqual([]);
    });

    it('should mirror an engine REVERB_ZONE_REMOVED without dispatching back', () => {
      store.getState().applyReverbZoneFromEngine('entity-9', reverbData, true);
      store.getState().applyReverbZoneRemovedFromEngine('entity-9');

      const state = store.getState();
      expect(state.reverbZones['entity-9']).toBeUndefined();
      expect(state.reverbZonesEnabled['entity-9']).toBeUndefined();

      expect(mockDispatch.mock.calls).toEqual([]);
    });

    it('should remove reverb zone', () => {
      store.getState().setReverbZone('entity-1', reverbData, true);
      expect(store.getState().reverbZones['entity-1']).toEqual(expect.objectContaining(reverbData));

      store.getState().removeReverbZone('entity-1');

      const state = store.getState();
      expect(state.reverbZones['entity-1']).toBeUndefined();
      expect(state.reverbZonesEnabled['entity-1']).toBeUndefined();

      expect(mockDispatch).toHaveBeenCalledWith('remove_reverb_zone', {
        entityId: 'entity-1',
      });
    });

    it('should handle removing non-existent reverb zone gracefully', () => {
      store.getState().removeReverbZone('non-existent');

      const state = store.getState();
      expect(state.reverbZones).toEqual({});
      expect(state.reverbZonesEnabled).toEqual({});

      expect(mockDispatch).toHaveBeenCalledWith('remove_reverb_zone', {
        entityId: 'non-existent',
      });
    });
  });

  describe('WASM dispatch', () => {
    const audioData: AudioData = {
      assetId: 'audio-1',
      volume: 0.8,
      pitch: 1.0,
      loopAudio: true,
      spatial: false,
      maxDistance: 50,
      refDistance: 1,
      rolloffFactor: 1,
      autoplay: false,
      bus: 'sfx',
    };

    it('should dispatch setAudio command', () => {
      store.getState().setAudio('entity-1', { volume: 0.5, loopAudio: false });

      expect(mockDispatch).toHaveBeenCalledWith('set_audio', {
        entityId: 'entity-1',
        volume: 0.5,
        loopAudio: false,
      });
    });

    it('should dispatch removeAudio command', () => {
      store.getState().removeAudio('entity-1');

      expect(mockDispatch).toHaveBeenCalledWith('remove_audio', {
        entityId: 'entity-1',
      });
    });

    it('should dispatch playAudio command', () => {
      store.getState().playAudio('entity-1');

      expect(mockDispatch).toHaveBeenCalledWith('play_audio', {
        entityId: 'entity-1',
      });
    });

    it('should dispatch stopAudio command', () => {
      store.getState().stopAudio('entity-1');

      expect(mockDispatch).toHaveBeenCalledWith('stop_audio', {
        entityId: 'entity-1',
      });
    });

    it('should dispatch pauseAudio command', () => {
      store.getState().pauseAudio('entity-1');

      expect(mockDispatch).toHaveBeenCalledWith('pause_audio', {
        entityId: 'entity-1',
      });
    });

    it('should dispatch with partial audio data', () => {
      store.getState().setAudio('entity-2', { assetId: 'audio-2' });

      expect(mockDispatch).toHaveBeenCalledWith('set_audio', {
        entityId: 'entity-2',
        assetId: 'audio-2',
      });
    });

    it('should dispatch with full audio data', () => {
      store.getState().setAudio('entity-3', audioData);

      expect(mockDispatch).toHaveBeenCalledWith('set_audio', {
        entityId: 'entity-3',
        ...audioData,
      });
    });
  });

  describe('Audio Snapshots', () => {
    it('should save snapshot and store in Zustand', () => {
      store.getState().saveAudioSnapshot('calm', 500);

      expect(audioManager.saveSnapshot).toHaveBeenCalledWith('calm', 500);

      const state = store.getState();
      expect(state.audioSnapshots['calm']).toEqual(expect.objectContaining({ name: 'calm' }));
      expect(state.audioSnapshots['calm'].name).toBe('calm');
      expect(state.audioSnapshots['calm'].crossfadeDurationMs).toBe(500);
    });

    it('should save snapshot with default crossfade duration', () => {
      store.getState().saveAudioSnapshot('default-dur');

      expect(audioManager.saveSnapshot).toHaveBeenCalledWith('default-dur', 1000);

      const state = store.getState();
      expect(state.audioSnapshots['default-dur']).toEqual(expect.objectContaining({ name: 'default-dur' }));
    });

    it('should load snapshot via audioManager', () => {
      // First save so it exists
      store.getState().saveAudioSnapshot('battle');
      store.getState().loadAudioSnapshot('battle', 2000);

      expect(audioManager.loadSnapshot).toHaveBeenCalledWith('battle', 2000);
    });

    it('should warn on loading non-existent snapshot', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.mocked(audioManager.loadSnapshot).mockReturnValueOnce(false);

      store.getState().loadAudioSnapshot('nonexistent');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('nonexistent'));
      warnSpy.mockRestore();
    });

    it('should delete snapshot from Zustand and audioManager', () => {
      store.getState().saveAudioSnapshot('temp');
      expect(store.getState().audioSnapshots['temp']).toEqual(expect.objectContaining({ name: 'temp' }));

      store.getState().deleteAudioSnapshot('temp');

      expect(audioManager.deleteSnapshot).toHaveBeenCalledWith('temp');
      expect(store.getState().audioSnapshots['temp']).toBeUndefined();
    });

    it('should list snapshot names from Zustand state', () => {
      store.getState().saveAudioSnapshot('snap-a');
      store.getState().saveAudioSnapshot('snap-b');

      const names = store.getState().listAudioSnapshots();
      expect(names).toContain('snap-a');
      expect(names).toContain('snap-b');
      expect(names).toHaveLength(2);
    });

    it('should sync bus volumes from loaded snapshot', () => {
      // Verify initial music bus volume is 0.8 (slice default)
      const initialMusicBus = store.getState().audioBuses.find(b => b.name === 'music');
      expect(initialMusicBus?.volume).toBe(0.8);

      store.getState().saveAudioSnapshot('vol-test');

      // The mock returns busStates with music: { volume: 0.65, muted: false }
      // which differs from the slice default of 0.8, proving the sync works
      store.getState().loadAudioSnapshot('vol-test');

      const state = store.getState();
      const musicBus = state.audioBuses.find(b => b.name === 'music');
      expect(musicBus?.volume).toBe(0.65);
      expect(mockDispatch).toHaveBeenCalledWith('update_audio_bus', { busName: 'music', volume: 0.65, muted: false });
    });

    it('should have empty audioSnapshots in initial state', () => {
      const state = store.getState();
      expect(state.audioSnapshots).toEqual({});
    });

    it('should set adaptive music intensity', () => {
      store.getState().setAdaptiveMusicIntensity(0.7);
      expect(store.getState().adaptiveMusicIntensity).toBe(0.7);
    });

    it('should set current music segment', () => {
      store.getState().setCurrentMusicSegment('boss');
      expect(store.getState().currentMusicSegment).toBe('boss');
    });
  });
});
