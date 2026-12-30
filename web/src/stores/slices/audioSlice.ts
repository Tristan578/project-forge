/**
 * Audio slice - manages audio, buses, reverb zones, and audio effects.
 */

import { StateCreator } from 'zustand';
import type { AudioData, AudioBusDef, EngineMode, AudioEffectDef, ReverbZoneData } from './types';
import { audioManager } from '@/lib/audio/audioManager';
import type { AudioSnapshot, MusicSegment } from '@/lib/audio/audioManager';

export interface AudioSlice {
  /**
   * Every entity's audio component, keyed by entity id.
   *
   * This replaced a single `primaryAudio`, which held whichever entity's
   * `AUDIO_CHANGED` arrived last. A scene with two sound sources kept one of
   * them, and the Web Audio graph — which needs an entry per entity — had
   * nothing to build from.
   */
  entityAudio: Record<string, AudioData>;
  audioBuses: AudioBusDef[];
  mixerPanelOpen: boolean;
  reverbZones: Record<string, ReverbZoneData>;
  reverbZonesEnabled: Record<string, boolean>;
  adaptiveMusicIntensity: number;
  /** The segments of the music, as its author defined them. */
  musicSegments: MusicSegment[];
  /** The segment that the music is in, or '' when it has none. */
  currentMusicSegment: string;
  audioSnapshots: Record<string, AudioSnapshot>;

  setAudio: (entityId: string, data: Partial<AudioData>) => void;
  removeAudio: (entityId: string) => void;
  playAudio: (entityId: string) => void;
  stopAudio: (entityId: string) => void;
  pauseAudio: (entityId: string) => void;
  setEntityAudio: (entityId: string, audio: AudioData | null) => void;
  setAudioBuses: (buses: AudioBusDef[]) => void;
  // The mixer is saved by the engine, so these four send every change to it. They
  // answer `false`, and do nothing, for a change that the engine would refuse.
  updateAudioBus: (busName: string, update: { volume?: number; muted?: boolean; soloed?: boolean }) => boolean;
  createAudioBus: (name: string, volume?: number) => boolean;
  deleteAudioBus: (busName: string) => boolean;
  setBusEffects: (busName: string, effects: AudioEffectDef[]) => boolean;
  toggleMixerPanel: () => void;
  crossfadeAudio: (fromEntityId: string, toEntityId: string, durationMs: number) => void;
  setReverbZone: (entityId: string, data: ReverbZoneData, enabled: boolean) => void;
  removeReverbZone: (entityId: string) => void;
  updateReverbZone: (entityId: string, data: ReverbZoneData) => void;
  /** State-only mirror of an engine `REVERB_ZONE_CHANGED`. Dispatches nothing. */
  applyReverbZoneFromEngine: (entityId: string, data: ReverbZoneData, enabled: boolean) => void;
  /** State-only mirror of an engine `REVERB_ZONE_REMOVED`. Dispatches nothing. */
  applyReverbZoneRemovedFromEngine: (entityId: string) => void;
  fadeInAudio: (entityId: string, durationMs: number) => void;
  fadeOutAudio: (entityId: string, durationMs: number) => void;
  playOneShotAudio: (assetId: string, options?: { position?: [number, number, number] | undefined; bus?: string | undefined; volume?: number | undefined; pitch?: number | undefined }) => void;
  addAudioLayer: (entityId: string, slotName: string, assetId: string, options?: { volume?: number | undefined; loop?: boolean | undefined; bus?: string | undefined }) => void;
  removeAudioLayer: (entityId: string, slotName: string) => void;
  setDuckingRule: (rule: { triggerBus: string; targetBus: string; duckLevel?: number | undefined; attackMs?: number | undefined; releaseMs?: number | undefined }) => void;
  setAdaptiveMusicIntensity: (intensity: number) => void;
  setCurrentMusicSegment: (segment: string) => void;
  setMusicSegments: (segments: MusicSegment[], current: string) => void;
  saveAudioSnapshot: (name: string, crossfadeDurationMs?: number) => void;
  listAudioSnapshots: () => string[];
  loadAudioSnapshot: (name: string, crossfadeDurationMs?: number) => void;
  deleteAudioSnapshot: (name: string) => void;
}

let dispatchCommand: ((command: string, payload: unknown) => void) | null = null;

export function setAudioDispatcher(dispatcher: (command: string, payload: unknown) => void): void {
  dispatchCommand = dispatcher;
}

/** Every sound ends in "master", and one without a bus of its own plays on "sfx". The engine refuses both too. */
export const PERMANENT_BUSES: ReadonlySet<string> = new Set(['master', 'sfx']);

/** Without segments, the music is not saved. */
const unsavedMusic = (state: AudioSlice & { engineMode?: EngineMode }) => (state.musicSegments.length > 0 ? unsaved(state) : {});

/** Stop undoes a change that is made during Play, so it leaves nothing to save. */
const unsaved = ({ engineMode }: { engineMode?: EngineMode }) =>
  engineMode === 'play' || engineMode === 'paused' ? {} : { sceneModified: true };

const clampVolume = (volume: number) => Math.min(1, Math.max(0, volume));

export const createAudioSlice: StateCreator<AudioSlice & { sceneModified?: boolean; engineMode?: EngineMode }, [], [], AudioSlice> = (set, get) => ({
  entityAudio: {},
  audioBuses: [
    { name: 'master', volume: 1.0, muted: false, soloed: false, effects: [] },
    { name: 'sfx', volume: 1.0, muted: false, soloed: false, effects: [] },
    { name: 'music', volume: 0.8, muted: false, soloed: false, effects: [] },
    { name: 'ambient', volume: 0.7, muted: false, soloed: false, effects: [] },
    { name: 'voice', volume: 1.0, muted: false, soloed: false, effects: [] },
  ],
  mixerPanelOpen: false,
  reverbZones: {},
  reverbZonesEnabled: {},
  adaptiveMusicIntensity: 0,
  musicSegments: [],
  currentMusicSegment: '',
  audioSnapshots: {},

  setAudio: (entityId, data) => {
    if (dispatchCommand) dispatchCommand('set_audio', { entityId, ...data });
  },
  removeAudio: (entityId) => {
    if (dispatchCommand) dispatchCommand('remove_audio', { entityId });
  },
  playAudio: (entityId) => {
    if (dispatchCommand) dispatchCommand('play_audio', { entityId });
  },
  stopAudio: (entityId) => {
    if (dispatchCommand) dispatchCommand('stop_audio', { entityId });
  },
  pauseAudio: (entityId) => {
    if (dispatchCommand) dispatchCommand('pause_audio', { entityId });
  },
  setEntityAudio: (entityId, audio) => {
    set(state => {
      if (audio === null) {
        const { [entityId]: _removed, ...rest } = state.entityAudio;
        return { entityAudio: rest };
      }
      return { entityAudio: { ...state.entityAudio, [entityId]: audio } };
    });
  },
  // State only: this is the engine's own answer, also after a load.
  setAudioBuses: (buses) => set({ audioBuses: buses }),
  updateAudioBus: (busName, change) => {
    const { audioBuses } = get();
    if (!audioBuses.some(({ name }) => name === busName)) return false;
    if (change.volume !== undefined && !Number.isFinite(change.volume)) return false;
    const update = change.volume === undefined ? change : { ...change, volume: clampVolume(change.volume) };
    set({
      audioBuses: audioBuses.map((bus) => (bus.name === busName ? { ...bus, ...update } : bus)),
      ...unsaved(get()),
    });
    if (dispatchCommand) dispatchCommand('update_audio_bus', { busName, ...update });
    return true;
  },
  createAudioBus: (name, volume = 1.0) => {
    const { audioBuses } = get();
    if (!name || !Number.isFinite(volume) || audioBuses.some((bus) => bus.name === name)) return false;
    const bus = { name, volume: clampVolume(volume), muted: false, soloed: false, effects: [] };
    set({ audioBuses: [...audioBuses, bus], ...unsaved(get()) });
    if (dispatchCommand) dispatchCommand('create_audio_bus', { name, volume: bus.volume });
    return true;
  },
  deleteAudioBus: (busName) => {
    const { audioBuses } = get();
    if (PERMANENT_BUSES.has(busName) || !audioBuses.some(({ name }) => name === busName)) return false;
    set({ audioBuses: audioBuses.filter(({ name }) => name !== busName), ...unsaved(get()) });
    if (dispatchCommand) dispatchCommand('delete_audio_bus', { busName });
    return true;
  },
  setBusEffects: (busName, effects) => {
    const { audioBuses } = get();
    if (!audioBuses.some(({ name }) => name === busName)) return false;
    if (effects.some(({ params }) => !Object.values(params).every(Number.isFinite))) return false;
    set({
      audioBuses: audioBuses.map((bus) => (bus.name === busName ? { ...bus, effects } : bus)),
      ...unsaved(get()),
    });
    if (dispatchCommand) dispatchCommand('set_bus_effects', { busName, effects });
    return true;
  },
  toggleMixerPanel: () => {
    const state = get();
    set({ mixerPanelOpen: !state.mixerPanelOpen });
  },
  crossfadeAudio: (fromEntityId, toEntityId, durationMs) => {
    audioManager.crossfade(fromEntityId, toEntityId, durationMs);
  },
  setReverbZone: (entityId, data, enabled) => {
    set(state => ({
      reverbZones: { ...state.reverbZones, [entityId]: data },
      reverbZonesEnabled: { ...state.reverbZonesEnabled, [entityId]: enabled },
    }));
    if (dispatchCommand) {
      // Two commands, because enablement is a separate marker component in the
      // engine and `SetReverbZonePayload` is `entityId` + a flattened
      // `ReverbZoneData` with no `enabled` field. Flattening one in — which this
      // did for its whole life — is silently discarded by serde, so the zone was
      // configured and never switched on.
      dispatchCommand('set_reverb_zone', { entityId, ...data });
      dispatchCommand('toggle_reverb_zone', { entityId, enabled });
    }
  },
  removeReverbZone: (entityId) => {
    set(state => {
      const { [entityId]: _, ...rest } = state.reverbZones;
      const { [entityId]: _enabled, ...restEnabled } = state.reverbZonesEnabled;
      return { reverbZones: rest, reverbZonesEnabled: restEnabled };
    });
    if (dispatchCommand) dispatchCommand('remove_reverb_zone', { entityId });
  },
  updateReverbZone: (entityId, data) => {
    set(state => ({ reverbZones: { ...state.reverbZones, [entityId]: data } }));
    // `set_reverb_zone`, not `update_reverb_zone`: the latter has never had an
    // engine dispatch arm, and `dispatchCommand` returns void, so every reverb
    // zone ever authored was dropped without a signal. Enablement is left alone
    // here — this is the edit path, and an edit must not switch a zone on.
    if (dispatchCommand) dispatchCommand('set_reverb_zone', { entityId, ...data });
  },
  applyReverbZoneFromEngine: (entityId, data, enabled) => {
    // State only. The engine emits `REVERB_ZONE_CHANGED` after applying a
    // command, so routing that back through `setReverbZone` — which dispatches —
    // is an unbounded per-frame ping-pong that also floods the history stack.
    set(state => ({
      reverbZones: { ...state.reverbZones, [entityId]: data },
      reverbZonesEnabled: { ...state.reverbZonesEnabled, [entityId]: enabled },
    }));
  },
  applyReverbZoneRemovedFromEngine: (entityId) => {
    set(state => {
      const { [entityId]: _, ...rest } = state.reverbZones;
      const { [entityId]: _enabled, ...restEnabled } = state.reverbZonesEnabled;
      return { reverbZones: rest, reverbZonesEnabled: restEnabled };
    });
  },
  fadeInAudio: (entityId, durationMs) => {
    audioManager.fadeIn(entityId, durationMs);
  },
  fadeOutAudio: (entityId, durationMs) => {
    audioManager.fadeOut(entityId, durationMs);
  },
  playOneShotAudio: (assetId, options) => {
    audioManager.playOneShot(assetId, options);
  },
  addAudioLayer: (entityId, slotName, assetId, options) => {
    audioManager.addLayer(entityId, slotName, assetId, options);
  },
  removeAudioLayer: (entityId, slotName) => {
    audioManager.removeLayer(entityId, slotName);
  },
  setDuckingRule: (rule) => {
    audioManager.addDuckingRule({
      triggerBus: rule.triggerBus,
      targetBus: rule.targetBus,
      duckLevel: rule.duckLevel ?? 0.3,
      attackMs: rule.attackMs ?? 50,
      releaseMs: rule.releaseMs ?? 300,
    });
  },
  setAdaptiveMusicIntensity: (intensity) => set({ adaptiveMusicIntensity: intensity, ...unsavedMusic(get()) }),
  setCurrentMusicSegment: (segment) => set({ currentMusicSegment: segment, ...unsavedMusic(get()) }),
  setMusicSegments: (musicSegments, current) => set({
    musicSegments, currentMusicSegment: current,
    ...(musicSegments.length > 0 ? unsaved(get()) : unsavedMusic(get())),
  }),
  listAudioSnapshots: () => {
    // Read from Zustand state (kept in sync by save/delete actions) to avoid
    // dual source-of-truth drift with audioManager's internal map.
    return Object.keys(get().audioSnapshots);
  },
  saveAudioSnapshot: (name, crossfadeDurationMs = 1000) => {
    const snapshot = audioManager.saveSnapshot(name, crossfadeDurationMs);
    set(state => ({
      audioSnapshots: { ...state.audioSnapshots, [name]: snapshot },
    }));
  },
  loadAudioSnapshot: (name, crossfadeDurationMs) => {
    const success = audioManager.loadSnapshot(name, crossfadeDurationMs);
    if (!success) {
      console.warn(`[AudioSlice] loadAudioSnapshot("${name}") failed — snapshot not found`);
      return;
    }
    const snapshot = audioManager.getSnapshot(name);
    if (snapshot) {
      // audioManager already fades to these. The answer of the engine then changes
      // nothing in it, so the fade goes on.
      for (const [busName, { volume, muted }] of Object.entries(snapshot.busStates)) {
        get().updateAudioBus(busName, { volume, muted });
      }
    }
  },
  deleteAudioSnapshot: (name) => {
    audioManager.deleteSnapshot(name);
    set(state => {
      const { [name]: _, ...rest } = state.audioSnapshots;
      return { audioSnapshots: rest };
    });
  },
});
