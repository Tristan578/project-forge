/**
 * Web Audio API singleton manager for game audio playback.
 *
 * Manages audio instances per entity, handles spatial audio, and provides
 * playback controls (play/stop/pause/resume). Works with the Rust engine's
 * AudioData component.
 */

import type { EffectInstance, AudioSnapshot, LoopPoint } from './audioTypes';
import { createEffectInstance as createEffect, generateIRBuffer } from './audioEffects';
import { detectLoopPoints as detectLoops } from './loopDetection';

// Re-export public types for backward compatibility
export type { AudioSnapshot, LoopPoint } from './audioTypes';

interface AudioInstance {
  entityId: string;
  assetId: string;
  source: AudioBufferSourceNode | null;
  gainNode: GainNode;
  pannerNode: PannerNode | null;
  isPlaying: boolean;
  isPaused: boolean;
  startTime: number;
  pauseOffset: number;
  loop: boolean;
  bus: string;
  /**
   * Playback rate, held on the instance rather than only on `source`.
   *
   * `source` exists only while a sound is playing, and `play()` builds a fresh
   * one each time — so a pitch set before playback, or set and then re-played,
   * was silently discarded.
   */
  pitch: number;
}

interface BusState {
  name: string;
  gainNode: GainNode;
  volume: number;
  muted: boolean;
  soloed: boolean;
  effectiveMuted: boolean;
  effects: EffectInstance[];
  /** The definitions that `effects` was built from. */
  effectsKey?: string;
  duckGainNode: GainNode;
}

/** Equal for equal effects, also when the engine sends the parameters in another order. */
function effectsKey(defs: Array<{ effectType: string; params: Record<string, number>; enabled: boolean }>): string {
  return JSON.stringify(defs.map(({ effectType, params, enabled }) => [
    effectType, enabled, Object.entries(params).map(([name, value]) => [name, Math.fround(value)]).sort(),
  ]));
}

interface DuckingRule {
  triggerBus: string;
  targetBus: string;
  duckLevel: number;
  attackMs: number;
  releaseMs: number;
}

interface StemConfig {
  assetId: string;
  baseVolume: number;
  /** Intensity range [min, max] — stem volume scales from 0 to baseVolume within this range */
  intensityRange: [number, number];
}

interface AdaptiveMusicTrack {
  trackId: string;
  stems: Map<string, StemConfig>;
  intensity: number;
  bus: string;
}

export interface AdaptiveMusicSnapshot {
  trackId: string;
  stems: Array<StemConfig & { name: string }>;
  intensity: number;
  bus: string;
}

interface PendingAudioStop {
  entityId: string;
  slot: string | undefined;
  instance: AudioInstance;
  source: AudioBufferSourceNode;
  session: number;
  deadline: number;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * Coerce a number into a range Web Audio will accept.
 *
 * Every numeric below reaches a Web Audio setter that throws `RangeError` on a
 * non-finite or out-of-range value — `maxDistance <= 0`, a negative
 * `refDistance` or `rolloffFactor` — and the values arrive from two places that
 * cannot be trusted to have checked. An LLM tool call reaches
 * `audioEntityHandlers` which copies the numbers off `args` on a bare
 * `!== undefined`, and the engine emits them without clamping either (contrast
 * `commands/audio.rs`'s bus path, which does `clamp(0.0, 1.0)`). A throw here
 * lands in `useEngineEvents`, which has no catch, so one bad number would take
 * down the whole event dispatch rather than one sound.
 *
 * `NaN` fails every comparison, so it is caught by the `Number.isFinite` guard
 * rather than by the clamp — this is the `||`-vs-`??` trap in numeric form.
 */
function clampFinite(value: number | undefined, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/**
 * The ranges the inspector's own controls offer, so a clamped value is always
 * one the user could have dialled in by hand.
 */
const VOLUME_RANGE = { min: 0, max: 1, fallback: 1 } as const;
const PITCH_RANGE = { min: 0.25, max: 4, fallback: 1 } as const;
const MAX_DISTANCE_RANGE = { min: 1, max: 100000, fallback: 50 } as const;
const REF_DISTANCE_RANGE = { min: 0.1, max: 100000, fallback: 1 } as const;
const ROLLOFF_RANGE = { min: 0, max: 10, fallback: 1 } as const;
/**
 * Normalized 0-1 controls (music intensity, occlusion amount). The fallback is
 * the inert end of each: calm music, no muffling.
 */
const NORMALIZED_RANGE = { min: 0, max: 1, fallback: 0 } as const;

export interface EntityAuxiliaryAudioSnapshot {
  readonly occludedIds: readonly string[];
  readonly layers: readonly {
    entityId: string; slot: string; assetId: string; volume: number; pitch: number;
    loop: boolean; spatial: boolean; bus: string;
  }[];
}

class AudioManager {
  private ctx: AudioContext | null = null;
  private instances: Map<string, AudioInstance> = new Map();
  private buffers: Map<string, AudioBuffer> = new Map();
  private buses: Map<string, BusState> = new Map();
  private irBuffers: Map<number, AudioBuffer> = new Map();
  /** `output` is the last node before the bus. */
  private oneShotInstances: Map<string, { source: AudioBufferSourceNode; gainNode: GainNode; output: AudioNode; bus: string }> = new Map();
  private oneShotCount = 0;
  private duckingRules: DuckingRule[] = [];
  private activeDuckTriggers: Map<string, number> = new Map();
  private occlusionEnabled: Set<string> = new Set();
  private occlusionFilters: Map<string, BiquadFilterNode> = new Map();
  // Note: Reverb-based occlusion is not yet implemented. Only lowpass filter + Q modulation is active.
  private adaptiveTracks: Map<string, AdaptiveMusicTrack> = new Map();
  private snapshots: Map<string, AudioSnapshot> = new Map();
  /** A paused game: the whole context stands still, and only `resumeAll` or `stopAll` starts it. */
  private isHeld = false;
  /** Goes up with `stopAll`, so that the end of an old fade cannot stop a sound of the next game. */
  private session = 0;
  private pendingStops = new Map<string, PendingAudioStop>();

  /**
   * Lazily initialize AudioContext (handles browser autoplay policy).
   */
  ensureContext(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      if (this.isHeld) this.ctx.suspend().catch(() => { /* closed */ });
      // Resume context on first user interaction if suspended
      if (this.ctx.state === 'suspended') {
        const resumeOnInteraction = () => {
          const detach = () => {
            document.removeEventListener('click', resumeOnInteraction);
            document.removeEventListener('keydown', resumeOnInteraction);
          };
          if (this.isHeld) return;
          if (this.ctx?.state !== 'suspended') {
            detach();
            return;
          }
          // Detach only once the context has actually resumed. The listeners
          // used to be removed unconditionally, so a rejected resume (a gesture
          // the browser did not accept as one) left audio suspended for the
          // rest of the session with nothing left to retry it -- and produced
          // an unhandled rejection on the way.
          this.ctx.resume().then(detach, () => {});
        };
        document.addEventListener('click', resumeOnInteraction);
        document.addEventListener('keydown', resumeOnInteraction);
      }
      // Initialize default buses
      this.initializeBuses();
    }
    return this.ctx;
  }

  /**
   * Initialize the default 5 audio buses.
   */
  private initializeBuses(): void {
    if (!this.ctx) return;

    const defaultBuses = [
      { name: 'master', volume: 1.0, muted: false, soloed: false },
      { name: 'sfx', volume: 1.0, muted: false, soloed: false },
      { name: 'music', volume: 0.8, muted: false, soloed: false },
      { name: 'ambient', volume: 0.7, muted: false, soloed: false },
      { name: 'voice', volume: 1.0, muted: false, soloed: false },
    ];

    for (const busConfig of defaultBuses) {
      const gainNode = this.ctx.createGain();
      gainNode.gain.value = busConfig.volume;

      const duckGainNode = this.ctx.createGain();
      duckGainNode.gain.value = 1.0;

      // Master bus: gainNode -> duckGainNode -> destination
      // Other buses: gainNode -> duckGainNode -> (will connect to master later)
      if (busConfig.name === 'master') {
        gainNode.connect(duckGainNode).connect(this.ctx.destination);
      }

      const bus: BusState = {
        name: busConfig.name,
        gainNode,
        volume: busConfig.volume,
        muted: busConfig.muted,
        soloed: busConfig.soloed,
        effectiveMuted: false,
        effects: [],
        duckGainNode,
      };

      this.buses.set(busConfig.name, bus);
    }

    // Connect non-master buses to master via duckGainNode
    const masterBus = this.buses.get('master')!;
    for (const bus of this.buses.values()) {
      if (bus.name !== 'master') {
        bus.gainNode.connect(bus.duckGainNode).connect(masterBus.gainNode);
      }
    }

    // Add default ducking rule: voice -> music
    this.addDuckingRule({
      triggerBus: 'voice',
      targetBus: 'music',
      duckLevel: 0.3,
      attackMs: 200,
      releaseMs: 500,
    });
  }

  /**
   * Load an audio buffer from ArrayBuffer data.
   */
  async loadBuffer(assetId: string, data: ArrayBuffer): Promise<void> {
    const ctx = this.ensureContext();
    try {
      const buffer = await ctx.decodeAudioData(data);
      this.buffers.set(assetId, buffer);
    } catch (err) {
      console.error(`[AudioManager] Failed to decode audio ${assetId}:`, err);
      throw err;
    }
  }

  /**
   * Returns the decoded AudioBuffer for a given asset ID, or undefined if not
   * yet loaded. Used by waveform extraction and other read-only buffer queries.
   */
  getBuffer(assetId: string): AudioBuffer | undefined {
    return this.buffers.get(assetId);
  }

  /**
   * Create an audio instance for an entity.
   */
  createInstance(
    entityId: string,
    assetId: string,
    audioData: {
      volume: number;
      pitch: number;
      loopAudio: boolean;
      spatial: boolean;
      maxDistance: number;
      refDistance: number;
      rolloffFactor: number;
      bus?: string;
    },
    slot?: string
  ): void {
    const ctx = this.ensureContext();
    const buffer = this.buffers.get(assetId);

    if (!buffer) {
      console.warn(`[AudioManager] Buffer ${assetId} not loaded for entity ${entityId}`);
      return;
    }

    const key = this.instanceKey(entityId, slot);

    // Replace any existing instance. `teardownInstance`, not `destroyInstance`:
    // swapping an entity's clip is not the entity going away, so it must not
    // drop that entity's occlusion filter.
    this.teardownInstance(entityId, slot);

    // Create gain node for volume control
    const gainNode = ctx.createGain();
    gainNode.gain.value = clampFinite(audioData.volume, VOLUME_RANGE.min, VOLUME_RANGE.max, VOLUME_RANGE.fallback);

    // Create panner node if spatial
    let pannerNode: PannerNode | null = null;
    if (audioData.spatial) {
      pannerNode = ctx.createPanner();
      pannerNode.distanceModel = 'inverse';
      pannerNode.refDistance = clampFinite(audioData.refDistance, REF_DISTANCE_RANGE.min, REF_DISTANCE_RANGE.max, REF_DISTANCE_RANGE.fallback);
      pannerNode.maxDistance = clampFinite(audioData.maxDistance, MAX_DISTANCE_RANGE.min, MAX_DISTANCE_RANGE.max, MAX_DISTANCE_RANGE.fallback);
      pannerNode.rolloffFactor = clampFinite(audioData.rolloffFactor, ROLLOFF_RANGE.min, ROLLOFF_RANGE.max, ROLLOFF_RANGE.fallback);
    }

    // Create instance
    const instance: AudioInstance = {
      entityId,
      assetId,
      source: null,
      gainNode,
      pannerNode,
      isPlaying: false,
      isPaused: false,
      startTime: 0,
      pauseOffset: 0,
      loop: audioData.loopAudio,
      bus: audioData.bus ?? 'sfx',
      // Clamped here as well as in `setPitch`, because `play()` writes this
      // straight onto `source.playbackRate` — a `pitch: 0` off a tool call
      // would otherwise be permanent silence with no error anywhere.
      pitch: clampFinite(audioData.pitch, PITCH_RANGE.min, PITCH_RANGE.max, PITCH_RANGE.fallback),
    };

    this.instances.set(key, instance);
  }

  private instanceKey(entityId: string, slot?: string): string {
    return slot ? `${entityId}:${slot}` : entityId;
  }

  /**
   * Start playback for an entity.
   */
  play(entityId: string, slot?: string): void {
    const key = this.instanceKey(entityId, slot);
    const instance = this.instances.get(key);
    if (!instance) {
      console.warn(`[AudioManager] Instance ${key} not found`);
      return;
    }

    if (instance.isPlaying) {
      return; // Already playing
    }

    const ctx = this.ensureContext();
    const buffer = this.buffers.get(instance.assetId);
    if (!buffer) {
      console.warn(`[AudioManager] Buffer ${instance.assetId} missing`);
      return;
    }

    // Create source node
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = instance.loop;
    source.playbackRate.value = instance.pitch;

    // Route through bus
    const bus = this.busFor(instance.bus);

    // Connect: source → gain → panner (if spatial) → [occlusionFilter] → busGainNode
    const occlusionFilter = this.occlusionFilters.get(instance.entityId);
    if (instance.pannerNode) {
      const lastNode = source.connect(instance.gainNode).connect(instance.pannerNode);
      if (occlusionFilter && this.occlusionEnabled.has(instance.entityId)) {
        lastNode.connect(occlusionFilter).connect(bus.gainNode);
      } else {
        lastNode.connect(bus.gainNode);
      }
    } else {
      const lastNode = source.connect(instance.gainNode);
      if (occlusionFilter && this.occlusionEnabled.has(instance.entityId)) {
        lastNode.connect(occlusionFilter).connect(bus.gainNode);
      } else {
        lastNode.connect(bus.gainNode);
      }
    }

    // Start from offset (for resume support)
    const offset = instance.pauseOffset;
    source.start(0, offset);
    instance.source = source;
    instance.isPlaying = true;
    instance.isPaused = false;
    instance.startTime = ctx.currentTime - offset;

    // Detect when non-looping sounds finish naturally
    if (!source.loop) {
      source.onended = () => {
        // WebAudio queues ended even when stop() explicitly retired a source.
        // The same instance may already own its replacement after Stop/Play
        // or Pause/Resume. A retired callback must not change that ownership.
        if (this.instances.get(key) !== instance || instance.source !== source) return;
        instance.source = null;
        instance.isPlaying = false;
        instance.pauseOffset = 0;
        source.onended = null;
        source.disconnect();
        this.checkDuckingOnStop(instance.bus);
      };
    }

    this.checkDuckingOnPlay(instance.bus);
  }

  /**
   * Stop playback and reset offset.
   */
  stop(entityId: string, slot?: string): void {
    const key = this.instanceKey(entityId, slot);
    this.cancelPendingStop(key);
    const instance = this.instances.get(key);
    if (!instance) return;
    const wasPlaying = instance.isPlaying;

    if (instance.source) {
      const source = instance.source;
      instance.source = null;
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Already stopped
      }
      source.disconnect();
    }

    instance.isPlaying = false;
    instance.isPaused = false;
    instance.pauseOffset = 0;
    instance.startTime = 0;

    if (wasPlaying) this.checkDuckingOnStop(instance.bus);
  }

  /**
   * Pause playback (records offset for resume).
   */
  pause(entityId: string, slot?: string): void {
    const key = this.instanceKey(entityId, slot);
    const instance = this.instances.get(key);
    if (!instance || !instance.isPlaying) return;
    this.cancelPendingStop(key);

    const ctx = this.ensureContext();
    const elapsed = ctx.currentTime - instance.startTime;
    instance.pauseOffset = elapsed;

    if (instance.source) {
      const source = instance.source;
      instance.source = null;
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Already stopped
      }
      source.disconnect();
    }

    instance.isPlaying = false;
    instance.isPaused = true;
    this.checkDuckingOnStop(instance.bus);
  }

  /**
   * Resume playback from paused offset.
   */
  resume(entityId: string, slot?: string): void {
    const key = this.instanceKey(entityId, slot);
    const instance = this.instances.get(key);
    if (!instance || !instance.isPaused) return;

    this.play(entityId, slot);
  }

  /** Update only the levels of the still-owned primary instance. Never rebuild
   * a live source or its layers just because a script changes gain or pitch. */
  updateInstanceLevels(entityId: string, assetId: string, volume?: number, pitch?: number): boolean {
    const instance = this.instances.get(this.instanceKey(entityId));
    if (!instance || instance.assetId !== assetId) return false;
    if (volume !== undefined) this.setVolume(entityId, volume);
    if (pitch !== undefined) this.setPitch(entityId, pitch);
    return true;
  }

  /**
   * Set volume for an entity's audio.
   */
  setVolume(entityId: string, volume: number, slot?: string): void {
    const key = this.instanceKey(entityId, slot);
    const instance = this.instances.get(key);
    if (!instance) return;
    // `Math.max(0, Math.min(1, NaN))` is `NaN`, which the gain setter rejects —
    // a clamp expressed with min/max alone does not exclude non-finite input.
    instance.gainNode.gain.value = clampFinite(volume, VOLUME_RANGE.min, VOLUME_RANGE.max, VOLUME_RANGE.fallback);
  }

  /**
   * Set pitch (playback rate) for an entity's audio.
   *
   * Records the rate on the instance as well as the live source, so it survives
   * the source being rebuilt by the next `play()` — and so it can be set on an
   * instance that is not playing yet.
   */
  setPitch(entityId: string, rate: number, slot?: string): void {
    const key = this.instanceKey(entityId, slot);
    const instance = this.instances.get(key);
    if (!instance) return;
    const clamped = clampFinite(rate, PITCH_RANGE.min, PITCH_RANGE.max, PITCH_RANGE.fallback);
    instance.pitch = clamped;
    if (instance.source) instance.source.playbackRate.value = clamped;
  }

  /**
   * Update spatial position for an entity's audio.
   */
  updatePosition(entityId: string, x: number, y: number, z: number, slot?: string): void {
    const key = this.instanceKey(entityId, slot);
    const instance = this.instances.get(key);
    if (!instance?.pannerNode) return;
    // Skip the frame rather than falling back to the origin: a non-finite
    // coordinate is a bad reading, and teleporting the sound to (0,0,0) would
    // be audible where holding the last good position is not.
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    instance.pannerNode.positionX.value = x;
    instance.pannerNode.positionY.value = y;
    instance.pannerNode.positionZ.value = z;
  }

  /**
   * Update listener (camera) position and orientation.
   */
  updateListener(
    x: number,
    y: number,
    z: number,
    fx: number,
    fy: number,
    fz: number
  ): void {
    // Same reasoning as `updatePosition`: a bad camera reading should leave the
    // listener where it was, not throw out of the per-frame update.
    if (![x, y, z, fx, fy, fz].every(Number.isFinite)) return;
    const ctx = this.ensureContext();
    const listener = ctx.listener;

    if (listener.positionX) {
      listener.positionX.value = x;
      listener.positionY.value = y;
      listener.positionZ.value = z;
      listener.forwardX.value = fx;
      listener.forwardY.value = fy;
      listener.forwardZ.value = fz;
      listener.upX.value = 0;
      listener.upY.value = 1;
      listener.upZ.value = 0;
    } else {
      // Fallback for older browsers
      listener.setPosition(x, y, z);
      listener.setOrientation(fx, fy, fz, 0, 1, 0);
    }
  }

  /**
   * Destroy an audio instance for an entity.
   */
  destroyInstance(entityId: string, slot?: string): void {
    // The occlusion filter is keyed by ENTITY, not by instance key, so it
    // belongs to the entity as a whole and only the slot-less destroy owns it.
    // Nothing else dropped it: `setOcclusion(id, false)` was the single delete
    // path, so an entity deleted while occluded left a live BiquadFilterNode
    // and a `Set` entry behind for the lifetime of the tab.
    //
    // Released OUTSIDE `teardownInstance` — i.e. before its missing-instance
    // bail — because `setOcclusion` builds the filter without needing an
    // instance to exist. An entity occluded while its clip was still decoding
    // (`createInstance` bails on a missing buffer) has a filter and no
    // instance, and `syncEntityAudioInstance` calls this with a null component
    // the moment the clip is cleared, so a release reached only via a live
    // instance never runs for exactly the entity holding the orphan.
    if (!slot) {
      this.releaseOcclusion(entityId);
    }

    this.teardownInstance(entityId, slot);
  }

  /** Retire an outgoing clip while its replacement decodes. The entity is
   * still present, so preserve its occlusion just as createInstance does. */
  retireClipForReplacement(entityId: string): void {
    this.teardownInstance(entityId);
    this.removeAllLayers(entityId);
  }

  /**
   * Tear down an instance's nodes without touching the entity's occlusion.
   *
   * Split out from `destroyInstance` because `createInstance` calls it to
   * REPLACE an instance, which is not the entity going away: routing that
   * through the public destroy silently disabled occlusion on every clip swap,
   * and — once the release moved ahead of the missing-instance bail — would
   * have disabled it on the decode-retry path too, which is the very case the
   * release exists to cover.
   */
  private teardownInstance(entityId: string, slot?: string): void {
    const key = this.instanceKey(entityId, slot);
    const instance = this.instances.get(key);
    if (!instance) return;

    this.stop(entityId, slot);

    // Disconnect nodes
    instance.gainNode.disconnect();
    instance.pannerNode?.disconnect();

    this.instances.delete(key);

    // If called without slot, also destroy all layers
    if (!slot) {
      this.removeAllLayers(entityId);
    }
  }

  /**
   * Drop an entity's occlusion filter and its enabled flag.
   *
   * Disconnecting matters as much as deleting: an undisconnected BiquadFilterNode
   * that is still wired into a bus keeps its whole upstream chain reachable, so
   * the "leak" is the graph, not just the map entry.
   */
  private releaseOcclusion(entityId: string): void {
    const filter = this.occlusionFilters.get(entityId);
    if (filter) {
      filter.disconnect();
      this.occlusionFilters.delete(entityId);
    }
    this.occlusionEnabled.delete(entityId);
  }

  /**
   * Forget a decoded buffer.
   *
   * Call this when the ASSET goes away, not when a scene or a play session
   * ends: `buffers` was written by `loadBuffer` and never deleted anywhere, so
   * every asset a user imported and then deleted stayed decoded in memory —
   * and decoded PCM is far larger than the compressed file it came from.
   *
   * Deliberately NOT called from `destroyAll`. Buffers outlive the scene by
   * design (see `resetEntityAudioGraphForScene`): the name→id aliases survive a
   * scene change precisely because the buffers they resolve to do, and dropping
   * them on Stop would leave every clip silent with no path to re-decode.
   */
  releaseBuffer(assetId: string): void {
    this.buffers.delete(assetId);
  }

  /**
   * Destroy all audio instances (used on Stop mode).
   */
  destroyAll(): void {
    for (const entityId of Array.from(this.instances.keys())) {
      this.destroyInstance(entityId);
    }
    // Instance keys carry a `:slot` suffix, so the loop above never reaches the
    // slot-less branch that releases occlusion for a layered entity. Sweep what
    // is left rather than relying on the key shape.
    for (const entityId of Array.from(this.occlusionFilters.keys())) {
      this.releaseOcclusion(entityId);
    }
    this.occlusionEnabled.clear();
    this.cancelAllOneShots();
  }

  private cancelPendingStop(key: string): void {
    const pending = this.pendingStops.get(key);
    if (pending && pending.timer !== null) clearTimeout(pending.timer);
    this.pendingStops.delete(key);
  }

  private schedulePendingStop(key: string, pending: PendingAudioStop): void {
    if (pending.timer !== null) {
      clearTimeout(pending.timer);
      pending.timer = null;
    }
    const ctx = this.ctx;
    if (!ctx || ctx.state === 'closed' || this.pendingStops.get(key) !== pending
      || this.session !== pending.session || this.instances.get(key) !== pending.instance
      || pending.instance.source !== pending.source) {
      if (this.pendingStops.get(key) === pending) this.cancelPendingStop(key);
      return;
    }
    if (this.isHeld) return;
    const remaining = Math.max(0, Math.ceil((pending.deadline - ctx.currentTime) * 1000 - 1e-6));
    pending.timer = setTimeout(() => {
      pending.timer = null;
      if (this.pendingStops.get(key) !== pending) return;
      // AudioContext time does not advance during Pause (or while autoplay is
      // suspended). A wall-clock timer is only a wake-up to check that clock.
      if (this.isHeld || ctx.currentTime + 1e-6 < pending.deadline
        || ctx.state !== 'running' || this.instances.get(key) !== pending.instance
        || pending.instance.source !== pending.source || this.session !== pending.session) {
        this.schedulePendingStop(key, pending);
        return;
      }
      this.stop(pending.entityId, pending.slot);
    }, ctx.state !== 'running' ? Math.max(50, remaining) : remaining);
  }

  private stopLater(entityId: string, delayMs: number, slot?: string): void {
    const key = this.instanceKey(entityId, slot);
    this.cancelPendingStop(key);
    const instance = this.instances.get(key);
    if (!instance?.source || !this.ctx) return;
    const pending: PendingAudioStop = {
      entityId, slot, instance, source: instance.source, session: this.session,
      deadline: this.ctx.currentTime + Math.max(0, delayMs) / 1000, timer: null,
    };
    this.pendingStops.set(key, pending);
    this.schedulePendingStop(key, pending);
  }

  /**
   * End every sound: those of objects, their layers, the stems of adaptive music and one-shots.
   * The instances stay, ready to play again, with their fades taken back.
   */
  stopAll(): void {
    this.session += 1;
    for (const key of this.pendingStops.keys()) this.cancelPendingStop(key);
    for (const [key, { entityId, gainNode }] of this.instances) {
      this.stop(entityId, key === entityId ? undefined : key.slice(entityId.length + 1));
      gainNode.gain.cancelScheduledValues(0);
    }
    this.cancelAllOneShots();
    // A one-shot that was cut off never reported its end.
    this.activeDuckTriggers.clear();
    for (const rule of this.duckingRules) this.releaseDuck(rule);
    this.resumeAll();
  }

  /** Hold every sound where it is. New ones wait, too. */
  pauseAll(): void {
    this.isHeld = true;
    for (const pending of this.pendingStops.values()) {
      if (pending.timer !== null) clearTimeout(pending.timer);
      pending.timer = null;
    }
    this.ctx?.suspend().catch(() => { /* closed */ });
  }

  resumeAll(): void {
    if (!this.isHeld) return;
    this.isHeld = false;
    this.ctx?.resume().catch(() => { /* the browser still waits for a click or a key */ });
    for (const [key, pending] of this.pendingStops) this.schedulePendingStop(key, pending);
  }

  /** The tracks of adaptive music that are set up. */
  getAdaptiveTracks(): string[] {
    return Array.from(this.adaptiveTracks.keys());
  }

  /** Copy authored definitions, not mutable track objects or playing instances. */
  captureAdaptiveMusic(): AdaptiveMusicSnapshot[] {
    return Array.from(this.adaptiveTracks.values(), (track) => ({
      trackId: track.trackId,
      intensity: track.intensity,
      bus: track.bus,
      stems: Array.from(track.stems, ([name, config]) => ({
        name, ...config, intensityRange: [...config.intensityRange] as [number, number],
      })),
    }));
  }

  /** Recreate the authored tracks silently; another Play starts them. */
  restoreAdaptiveMusic(tracks: readonly AdaptiveMusicSnapshot[]): void {
    for (const id of this.getAdaptiveTracks()) this.stopAdaptiveMusic(id);
    for (const track of tracks) {
      this.setAdaptiveMusic(track.trackId, track.stems, {
        bus: track.bus, initialIntensity: track.intensity, autoplay: false,
      });
    }
  }

  /** Start the stems of a track that are not playing. */
  playAdaptiveMusic(trackId: string): void {
    const entityId = `adaptive_${trackId}`;
    for (const slot of this.getEntitySlots(entityId)) this.play(entityId, slot);
  }

  /**
   * Check if an entity's audio is currently playing.
   */
  isPlaying(entityId: string, slot?: string): boolean {
    const key = this.instanceKey(entityId, slot);
    const instance = this.instances.get(key);
    return instance?.isPlaying ?? false;
  }

  /**
   * Get a map of entity IDs to their playing state.
   * Used to sync audio state to the script worker each tick.
   */
  getPlayingStates(): Record<string, boolean> {
    const states: Record<string, boolean> = {};
    for (const [key, instance] of this.instances) {
      // Only include primary instances (no slot separator)
      if (!key.includes(':')) {
        states[key] = instance.isPlaying;
      }
    }
    return states;
  }

  // --- Audio Layers ---
  addLayer(entityId: string, slotName: string, assetId: string, options?: {
    volume?: number | undefined; pitch?: number | undefined; loop?: boolean | undefined; spatial?: boolean | undefined; bus?: string | undefined; autoplay?: boolean | undefined;
  }): void {
    const ctx = this.ensureContext();
    const buffer = this.buffers.get(assetId);
    if (!buffer) {
      console.warn(`[AudioManager] Buffer ${assetId} not loaded for layer ${slotName}`);
      return;
    }
    // Cap layers per entity at 8
    const layerCount = Array.from(this.instances.keys()).filter(k => k.startsWith(`${entityId}:`)).length;
    if (layerCount >= 8) {
      console.warn(`[AudioManager] Max 8 layers per entity reached for ${entityId}`);
      return;
    }
    const key = this.instanceKey(entityId, slotName);
    // Destroy existing layer with same name
    if (this.instances.has(key)) {
      this.destroyInstance(entityId, slotName);
    }
    const gainNode = ctx.createGain();
    gainNode.gain.value = clampFinite(options?.volume, VOLUME_RANGE.min, VOLUME_RANGE.max, VOLUME_RANGE.fallback);
    let pannerNode: PannerNode | null = null;
    if (options?.spatial) {
      pannerNode = ctx.createPanner();
      pannerNode.distanceModel = 'inverse';
      pannerNode.refDistance = 1;
      pannerNode.maxDistance = 50;
      pannerNode.rolloffFactor = 1;
      // Copy spatial position from primary instance
      const primary = this.instances.get(entityId);
      if (primary?.pannerNode) {
        pannerNode.positionX.value = primary.pannerNode.positionX.value;
        pannerNode.positionY.value = primary.pannerNode.positionY.value;
        pannerNode.positionZ.value = primary.pannerNode.positionZ.value;
      }
    }
    const instance: AudioInstance = {
      entityId,
      assetId,
      source: null,
      gainNode,
      pannerNode,
      isPlaying: false,
      isPaused: false,
      startTime: 0,
      pauseOffset: 0,
      loop: options?.loop ?? false,
      bus: options?.bus ?? 'sfx',
      // `options.pitch` was accepted by this signature and read by nothing — a
      // layer's pitch was dropped on the floor at every call site.
      pitch: clampFinite(options?.pitch, PITCH_RANGE.min, PITCH_RANGE.max, PITCH_RANGE.fallback),
    };
    this.instances.set(key, instance);
    // Authored adaptive music can be rebuilt silently on Stop.
    if (options?.autoplay !== false) this.play(entityId, slotName);
  }

  removeLayer(entityId: string, slotName: string): void {
    this.destroyInstance(entityId, slotName);
  }

  removeAllLayers(entityId: string): void {
    const layerKeys = Array.from(this.instances.keys()).filter(k => k.startsWith(`${entityId}:`));
    for (const key of layerKeys) {
      const parts = key.split(':');
      this.destroyInstance(entityId, parts.slice(1).join(':'));
    }
  }

  /** Capture the authored auxiliary configuration of actual scene entities;
   * adaptive stems have their own snapshot. Playback position is not authoring. */
  captureEntityAuxiliaryAudio(entityIds: readonly string[]): EntityAuxiliaryAudioSnapshot {
    const occludedIds = entityIds.filter(id => this.isOcclusionEnabled(id));
    const layers: EntityAuxiliaryAudioSnapshot['layers'][number][] = [];
    for (const entityId of entityIds) {
      for (const slot of this.getEntitySlots(entityId)) {
        if (!slot) continue;
        const instance = this.instances.get(this.instanceKey(entityId, slot));
        if (!instance) continue;
        layers.push({ entityId, slot, assetId: instance.assetId, volume: instance.gainNode.gain.value,
          pitch: instance.pitch, loop: instance.loop, spatial: instance.pannerNode !== null, bus: instance.bus });
      }
    }
    return { occludedIds, layers };
  }

  /** Recreate authored flags and layers silently after a same-scene rebuild.
   * No runtime-only sources or occlusion flags are added by this snapshot. */
  restoreEntityAuxiliaryAudio(snapshot: EntityAuxiliaryAudioSnapshot): void {
    for (const entityId of snapshot.occludedIds) this.setOcclusion(entityId, true);
    for (const layer of snapshot.layers) {
      this.addLayer(layer.entityId, layer.slot, layer.assetId, {
        volume: layer.volume, pitch: layer.pitch, loop: layer.loop, spatial: layer.spatial,
        bus: layer.bus, autoplay: false,
      });
    }
  }

  getEntitySlots(entityId: string): string[] {
    const slots: string[] = [];
    for (const key of this.instances.keys()) {
      if (key === entityId) {
        slots.push('');
      } else if (key.startsWith(`${entityId}:`)) {
        slots.push(key.substring(entityId.length + 1));
      }
    }
    return slots;
  }

  crossfade(fromEntityId: string, toEntityId: string, durationMs: number, fromSlot?: string, toSlot?: string): void {
    if (fromEntityId === toEntityId && fromSlot === toSlot) {
      console.warn('[AudioManager] Cannot crossfade to same source');
      return;
    }
    const ctx = this.ensureContext();
    const now = ctx.currentTime;
    const duration = durationMs / 1000;
    const fromKey = this.instanceKey(fromEntityId, fromSlot);
    const toKey = this.instanceKey(toEntityId, toSlot);
    const fromInstance = this.instances.get(fromKey);
    const toInstance = this.instances.get(toKey);
    if (fromInstance) {
      fromInstance.gainNode.gain.cancelScheduledValues(now);
      fromInstance.gainNode.gain.setValueAtTime(fromInstance.gainNode.gain.value, now);
      fromInstance.gainNode.gain.linearRampToValueAtTime(0, now + duration);
      this.stopLater(fromEntityId, durationMs, fromSlot);
    }
    if (toInstance) {
      this.cancelPendingStop(toKey);
      const rawCrossfadeGain = toInstance.gainNode.gain.value;
      const targetVolume = Number.isFinite(rawCrossfadeGain) && rawCrossfadeGain > 0 ? rawCrossfadeGain : 1.0;
      toInstance.gainNode.gain.cancelScheduledValues(now);
      toInstance.gainNode.gain.setValueAtTime(0, now);
      toInstance.gainNode.gain.linearRampToValueAtTime(targetVolume, now + duration);
      if (!toInstance.isPlaying) {
        this.play(toEntityId, toSlot);
      }
    }
  }

  fadeIn(entityId: string, durationMs: number, slot?: string): void {
    const ctx = this.ensureContext();
    const now = ctx.currentTime;
    const key = this.instanceKey(entityId, slot);
    const instance = this.instances.get(key);
    this.cancelPendingStop(key);
    if (!instance) return;
    const rawFadeInGain = instance.gainNode.gain.value;
    const targetVolume = Number.isFinite(rawFadeInGain) && rawFadeInGain > 0 ? rawFadeInGain : 1.0;
    instance.gainNode.gain.cancelScheduledValues(now);
    instance.gainNode.gain.setValueAtTime(0, now);
    instance.gainNode.gain.linearRampToValueAtTime(targetVolume, now + durationMs / 1000);
    if (!instance.isPlaying) {
      this.play(entityId, slot);
    }
  }

  fadeOut(entityId: string, durationMs: number, stopAfter: boolean = true, slot?: string): void {
    const ctx = this.ensureContext();
    const now = ctx.currentTime;
    const key = this.instanceKey(entityId, slot);
    const instance = this.instances.get(key);
    if (!instance) return;
    instance.gainNode.gain.cancelScheduledValues(now);
    instance.gainNode.gain.setValueAtTime(instance.gainNode.gain.value, now);
    instance.gainNode.gain.linearRampToValueAtTime(0, now + durationMs / 1000);
    if (stopAfter) {
      this.stopLater(entityId, durationMs, slot);
    }
  }

  playOneShot(assetId: string, options?: {
    position?: [number, number, number] | undefined; bus?: string | undefined; volume?: number | undefined; pitch?: number | undefined;
  }): string {
    const ctx = this.ensureContext();
    const buffer = this.buffers.get(assetId);
    if (!buffer) {
      console.warn(`[AudioManager] Buffer ${assetId} not loaded for one-shot`);
      return '';
    }
    // Cap one-shots at 32
    if (this.oneShotInstances.size >= 32) {
      const oldest = this.oneShotInstances.keys().next().value;
      if (oldest) this.cancelOneShot(oldest);
    }
    const id = `__oneshot_${++this.oneShotCount}`;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = false;
    if (options?.pitch !== undefined) {
      source.playbackRate.value = clampFinite(options.pitch, PITCH_RANGE.min, PITCH_RANGE.max, PITCH_RANGE.fallback);
    }
    const gainNode = ctx.createGain();
    gainNode.gain.value = clampFinite(options?.volume, VOLUME_RANGE.min, VOLUME_RANGE.max, VOLUME_RANGE.fallback);
    let pannerNode: PannerNode | null = null;
    if (options?.position) {
      pannerNode = ctx.createPanner();
      pannerNode.distanceModel = 'inverse';
      pannerNode.refDistance = 1;
      pannerNode.maxDistance = 50;
      pannerNode.rolloffFactor = 1;
      // A coordinate is unbounded but must still be finite: `positionX.value`
      // rejects `NaN`, and this array comes straight off a tool call.
      pannerNode.positionX.value = clampFinite(options.position[0], -Infinity, Infinity, 0);
      pannerNode.positionY.value = clampFinite(options.position[1], -Infinity, Infinity, 0);
      pannerNode.positionZ.value = clampFinite(options.position[2], -Infinity, Infinity, 0);
    }
    const busName = options?.bus ?? 'sfx';
    source.connect(gainNode);
    if (pannerNode) gainNode.connect(pannerNode);
    const output = pannerNode ?? gainNode;
    output.connect(this.busFor(busName).gainNode);
    source.onended = () => {
      source.disconnect();
      gainNode.disconnect();
      pannerNode?.disconnect();
      this.oneShotInstances.delete(id);
    };
    source.start();
    this.oneShotInstances.set(id, { source, gainNode, output, bus: busName });
    // Check ducking after one-shot plays
    this.checkDuckingOnPlay(busName);
    return id;
  }

  cancelOneShot(id: string): void {
    const oneshot = this.oneShotInstances.get(id);
    if (oneshot) {
      try { oneshot.source.stop(); } catch { /* already stopped */ }
      oneshot.source.disconnect();
      oneshot.gainNode.disconnect();
      this.oneShotInstances.delete(id);
    }
  }

  cancelAllOneShots(): void {
    for (const id of Array.from(this.oneShotInstances.keys())) {
      this.cancelOneShot(id);
    }
  }

  addDuckingRule(rule: DuckingRule): void {
    this.duckingRules = this.duckingRules.filter(
      r => !(r.triggerBus === rule.triggerBus && r.targetBus === rule.targetBus)
    );
    this.duckingRules.push(rule);
  }

  removeDuckingRule(triggerBus: string, targetBus: string): void {
    this.duckingRules = this.duckingRules.filter(
      r => !(r.triggerBus === triggerBus && r.targetBus === targetBus)
    );
  }

  getDuckingRules(): DuckingRule[] {
    return [...this.duckingRules];
  }

  private checkDuckingOnPlay(busName: string): void {
    const count = (this.activeDuckTriggers.get(busName) ?? 0) + 1;
    this.activeDuckTriggers.set(busName, count);
    if (count === 1) {
      for (const rule of this.duckingRules) {
        if (rule.triggerBus === busName) {
          this.applyDuck(rule);
        }
      }
    }
  }

  private checkDuckingOnStop(busName: string): void {
    const count = Math.max(0, (this.activeDuckTriggers.get(busName) ?? 0) - 1);
    this.activeDuckTriggers.set(busName, count);
    if (count === 0) {
      for (const rule of this.duckingRules) {
        if (rule.triggerBus === busName) {
          this.releaseDuck(rule);
        }
      }
    }
  }

  private applyDuck(rule: DuckingRule): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const targetBus = this.buses.get(rule.targetBus);
    if (!targetBus) return;
    const now = ctx.currentTime;
    targetBus.duckGainNode.gain.cancelScheduledValues(now);
    targetBus.duckGainNode.gain.setValueAtTime(targetBus.duckGainNode.gain.value, now);
    targetBus.duckGainNode.gain.linearRampToValueAtTime(rule.duckLevel, now + rule.attackMs / 1000);
  }

  private releaseDuck(rule: DuckingRule): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const targetBus = this.buses.get(rule.targetBus);
    if (!targetBus) return;
    const now = ctx.currentTime;
    targetBus.duckGainNode.gain.cancelScheduledValues(now);
    targetBus.duckGainNode.gain.setValueAtTime(targetBus.duckGainNode.gain.value, now);
    targetBus.duckGainNode.gain.linearRampToValueAtTime(1.0, now + rule.releaseMs / 1000);
  }

  /**
   * Set the volume of a bus.
   */
  setBusVolume(busName: string, volume: number): void {
    const bus = this.buses.get(busName);
    if (!bus) return;
    bus.volume = Math.max(0, Math.min(1, volume));
    this.recomputeEffectiveGains();
  }

  /**
   * Set the mute state of a bus.
   */
  muteBus(busName: string, muted: boolean): void {
    const bus = this.buses.get(busName);
    if (!bus) return;
    bus.muted = muted;
    this.recomputeEffectiveGains();
  }

  /**
   * Set the solo state of a bus.
   */
  soloBus(busName: string, soloed: boolean): void {
    const bus = this.buses.get(busName);
    if (!bus) return;
    bus.soloed = soloed;
    this.recomputeEffectiveGains();
  }

  /**
   * Get the current volume of a bus.
   */
  getBusVolume(busName: string): number {
    const bus = this.buses.get(busName);
    return bus?.volume ?? 1.0;
  }

  /**
   * Check if a bus is muted.
   */
  isBusMuted(busName: string): boolean {
    const bus = this.buses.get(busName);
    return bus?.effectiveMuted ?? false;
  }

  /**
   * Recompute effective gains for all buses based on solo/mute state.
   *
   * Rules:
   * - If ANY bus is soloed, all non-soloed buses are effectively muted.
   * - A bus that is both soloed and muted is still muted.
   * - Master bus is never affected by solo (it sums everything).
   */
  private recomputeEffectiveGains(): void {
    const anySoloed = Array.from(this.buses.values()).some(
      (b) => b.name !== 'master' && b.soloed
    );

    for (const bus of this.buses.values()) {
      if (bus.name === 'master') {
        bus.effectiveMuted = bus.muted;
      } else {
        bus.effectiveMuted = bus.muted || (anySoloed && !bus.soloed);
      }
      bus.gainNode.gain.value = bus.effectiveMuted ? 0 : bus.volume;
    }
  }

  /**
   * Create a new audio bus.
   */
  createBus(name: string, volume: number = 1.0): void {
    if (!this.ctx || this.buses.has(name)) return;

    const gainNode = this.ctx.createGain();
    gainNode.gain.value = volume;

    const duckGainNode = this.ctx.createGain();
    duckGainNode.gain.value = 1.0;

    const bus: BusState = {
      name,
      gainNode,
      volume,
      muted: false,
      soloed: false,
      effectiveMuted: false,
      effects: [],
      duckGainNode,
    };

    this.buses.set(name, bus);

    // Connect to master: gainNode → duckGainNode → masterBus.gainNode
    const masterBus = this.buses.get('master');
    if (masterBus) {
      gainNode.connect(duckGainNode).connect(masterBus.gainNode);
    }
    // A bus with this name can have been deleted while its sounds went on elsewhere.
    this.rerouteSoundsOf(name);
  }

  /**
   * The bus that a sound plays on. A scene can lack the bus that a sound names, and
   * "sfx" too (a file, or an older save). "master" is always there.
   */
  private busFor(name: string | undefined): BusState {
    return this.buses.get(name ?? 'sfx') ?? this.buses.get('sfx') ?? this.buses.get('master')!;
  }

  /** Move what is playing on `name` to the bus that this name leads to now. */
  private rerouteSoundsOf(name: string): void {
    for (const instance of this.instances.values()) {
      if (instance.bus === name) this.rerouteInstance(instance);
    }
    for (const oneShot of this.oneShotInstances.values()) {
      if (oneShot.bus !== name) continue;
      oneShot.output.disconnect();
      oneShot.output.connect(this.busFor(name).gainNode);
    }
  }

  /**
   * Delete an audio bus. Its sounds keep its name and play on {@link busFor}, so they
   * come back to it if a bus with this name is made again.
   */
  deleteBus(name: string): void {
    if (name === 'master' || !this.buses.has(name)) return;

    const bus = this.buses.get(name)!;

    // Disconnect and remove bus
    bus.gainNode.disconnect();
    bus.duckGainNode.disconnect();
    for (const fx of bus.effects) {
      fx.outputNode.disconnect();
    }
    this.buses.delete(name);
    this.rerouteSoundsOf(name);
  }

  /**
   * Apply full bus configuration from Rust (bulk sync).
   *
   * It comes for every step of a slider, so only what changed is touched: building
   * the effects again interrupts the sound, and setting the gains ends a fade.
   */
  applyBusConfig(config: { buses: Array<{ name: string; volume: number; muted: boolean; soloed: boolean; effects: Array<{ effectType: string; params: Record<string, number>; enabled: boolean }> }> }): void {
    if (!this.ctx) {
      this.ensureContext();
    }

    // Remove buses not in config (except default ones)
    const configNames = new Set(config.buses.map((b) => b.name));
    let gainsChanged = false;
    for (const busName of this.buses.keys()) {
      if (!configNames.has(busName)) {
        this.deleteBus(busName);
        gainsChanged = true;
      }
    }

    // Create or update buses
    for (const busConfig of config.buses) {
      if (!this.buses.has(busConfig.name)) {
        this.createBus(busConfig.name, busConfig.volume);
        gainsChanged = true;
      }

      const bus = this.buses.get(busConfig.name);
      if (bus) {
        // The engine rounds a volume to an f32.
        gainsChanged ||= Math.fround(bus.volume) !== Math.fround(busConfig.volume)
          || bus.muted !== busConfig.muted
          || bus.soloed !== busConfig.soloed;
        bus.volume = busConfig.volume;
        bus.muted = busConfig.muted;
        bus.soloed = busConfig.soloed;
        if ((bus.effectsKey ?? '[]') !== effectsKey(busConfig.effects)) {
          this.setBusEffects(busConfig.name, busConfig.effects);
        }
      }
    }

    if (gainsChanged) this.recomputeEffectiveGains();
  }

  /**
   * Set the full effects chain for a bus.
   */
  setBusEffects(busName: string, effectDefs: Array<{ effectType: string; params: Record<string, number>; enabled: boolean }>): void {
    const bus = this.buses.get(busName);
    if (!bus) return;

    // Disconnect current chain
    this.disconnectBusChain(bus);

    // Create new effect instances
    bus.effects = effectDefs
      .filter((def) => def.enabled)
      .map((def) => this.createEffectInstance(def));
    bus.effectsKey = effectsKey(effectDefs);

    // Reconnect chain
    this.connectBusChain(bus);
  }

  /**
   * Disconnect a bus from its current chain and master.
   */
  private disconnectBusChain(bus: BusState): void {
    bus.gainNode.disconnect();
    bus.duckGainNode.disconnect();
    for (const fx of bus.effects) {
      fx.outputNode.disconnect();
    }
  }

  /**
   * Connect bus → effects → duckGainNode → master (or destination for master bus).
   */
  private connectBusChain(bus: BusState): void {
    if (!this.ctx) return;

    const target =
      bus.name === 'master'
        ? this.ctx.destination
        : this.buses.get('master')!.gainNode;

    if (bus.effects.length === 0) {
      bus.gainNode.connect(bus.duckGainNode).connect(target);
      return;
    }

    // Chain: busGain → fx0.input → fx0.output → fx1.input → ... → duckGainNode → target
    bus.gainNode.connect(bus.effects[0].inputNode);
    for (let i = 0; i < bus.effects.length - 1; i++) {
      bus.effects[i].outputNode.connect(bus.effects[i + 1].inputNode);
    }
    bus.effects[bus.effects.length - 1].outputNode.connect(bus.duckGainNode).connect(target);
  }

  /**
   * Create an EffectInstance from a definition.
   */
  private createEffectInstance(def: { effectType: string; params: Record<string, number>; enabled: boolean }): EffectInstance {
    if (!this.ctx) throw new Error('AudioContext not initialized');
    return createEffect(this.ctx, def, (presetIndex) => this.getIRBuffer(presetIndex));
  }

  private getIRBuffer(presetIndex: number): AudioBuffer {
    if (this.irBuffers.has(presetIndex)) return this.irBuffers.get(presetIndex)!;
    const buffer = generateIRBuffer(this.ctx!, presetIndex);
    this.irBuffers.set(presetIndex, buffer);
    return buffer;
  }

  // --- Adaptive Music ---

  /**
   * Set up an adaptive music track with multiple stems.
   * Each stem has an intensity range that controls its volume.
   * Low intensity: only ambient/pad stems play. High intensity: all stems play.
   */
  setAdaptiveMusic(
    trackId: string,
    stems: Array<{ name: string; assetId: string; baseVolume?: number | undefined; intensityRange?: [number, number] | undefined }>,
    options?: { bus?: string | undefined; initialIntensity?: number | undefined; autoplay?: boolean | undefined }
  ): void {
    // Stop any existing track with this ID
    this.stopAdaptiveMusic(trackId);

    const bus = options?.bus ?? 'music';
    const stemMap = new Map<string, StemConfig>();

    // Default intensity ranges: ambient 0-0.3, pad 0-0.5, melody 0.3-0.8, drums 0.5-1.0
    const defaultRanges: Record<string, [number, number]> = {
      ambient: [0, 0.3],
      pad: [0, 0.5],
      bass: [0.2, 0.7],
      melody: [0.3, 0.8],
      drums: [0.5, 1.0],
      percussion: [0.5, 1.0],
    };

    for (const stem of stems) {
      const range = stem.intensityRange ?? defaultRanges[stem.name.toLowerCase()] ?? [0, 1];
      stemMap.set(stem.name, {
        assetId: stem.assetId,
        baseVolume: stem.baseVolume ?? 1.0,
        intensityRange: range,
      });
    }

    const track: AdaptiveMusicTrack = {
      trackId,
      stems: stemMap,
      intensity: options?.initialIntensity ?? 0,
      bus,
    };

    this.adaptiveTracks.set(trackId, track);

    // Create audio layers for each stem
    for (const [stemName, config] of stemMap) {
      const entityId = `adaptive_${trackId}`;
      const vol = this.computeStemVolume(config, track.intensity);
      this.addLayer(entityId, stemName, config.assetId, {
        volume: vol,
        loop: true,
        bus,
        autoplay: options?.autoplay,
      });
    }
  }

  /**
   * Set the intensity of an adaptive music track (0.0 = calm, 1.0 = max action).
   * Smoothly ramps stem volumes based on their intensity ranges.
   *
   * Returns `true` when the intensity was applied to a registered track and
   * `false` when no track with `trackId` exists (the call is otherwise a no-op).
   * The `set_music_intensity` chat handler and script command ignore the return
   * (a preceding `set_adaptive_music`/`loadStems` always registers the track
   * first), but the inspector's slider uses it: the UI-only path has no such
   * guarantee, so a `false` return is what lets it tell the user to configure
   * stems instead of silently moving a slider that changes nothing.
   */
  setMusicIntensity(trackId: string, intensity: number, rampMs?: number): boolean {
    const track = this.adaptiveTracks.get(trackId);
    if (!track) {
      console.warn(`[AudioManager] Adaptive track not found: ${trackId}`);
      return false;
    }

    // `Math.max(0, Math.min(1, NaN))` is NaN — a min/max clamp does not exclude
    // non-finite input, and a NaN intensity reaches `linearRampToValueAtTime`
    // through `computeStemVolume` and throws. `forge.audio.setMusicIntensity`
    // hands this whatever a user script passed.
    const clamped = clampFinite(intensity, NORMALIZED_RANGE.min, NORMALIZED_RANGE.max, NORMALIZED_RANGE.fallback);
    track.intensity = clamped;

    const ctx = this.ctx;
    // The track exists and its target intensity is recorded; the live ramp just
    // waits for an audio context. Report success so the caller does not treat a
    // registered track as missing.
    if (!ctx) return true;

    const rampDuration = (rampMs ?? 500) / 1000;
    const now = ctx.currentTime;
    const entityId = `adaptive_${trackId}`;

    for (const [stemName, config] of track.stems) {
      const key = this.instanceKey(entityId, stemName);
      const instance = this.instances.get(key);
      if (!instance) continue;

      const targetVol = this.computeStemVolume(config, clamped);
      instance.gainNode.gain.cancelScheduledValues(now);
      instance.gainNode.gain.setValueAtTime(instance.gainNode.gain.value, now);
      instance.gainNode.gain.linearRampToValueAtTime(targetVol, now + rampDuration);
    }

    return true;
  }

  /**
   * Stop and remove an adaptive music track.
   */
  stopAdaptiveMusic(trackId: string): void {
    const track = this.adaptiveTracks.get(trackId);
    if (!track) return;

    const entityId = `adaptive_${trackId}`;
    this.removeAllLayers(entityId);
    this.adaptiveTracks.delete(trackId);
  }

  /**
   * Get current intensity for an adaptive music track.
   */
  getMusicIntensity(trackId: string): number {
    return this.adaptiveTracks.get(trackId)?.intensity ?? 0;
  }

  /**
   * Compute stem volume based on intensity and the stem's range.
   */
  private computeStemVolume(config: StemConfig, intensity: number): number {
    const [min, max] = config.intensityRange;
    if (intensity <= min) return 0;
    if (intensity >= max) return config.baseVolume;
    // Linear interpolation within the range
    const t = (intensity - min) / (max - min);
    return config.baseVolume * t;
  }

  /**
   * Enable or disable audio occlusion for an entity.
   * When enabled, low-pass filtering is applied when geometry blocks listener-source line.
   */
  setOcclusion(entityId: string, enabled: boolean): void {
    if (enabled) {
      this.occlusionEnabled.add(entityId);
      // Create low-pass filter if needed
      if (!this.occlusionFilters.has(entityId)) {
        const ctx = this.ensureContext();
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 5000; // Start unoccluded
        filter.Q.value = 1.0;
        this.occlusionFilters.set(entityId, filter);
      }
      // Reconnect active instance to insert filter into signal chain
      this.reconnectInstance(entityId);
    } else {
      this.occlusionEnabled.delete(entityId);
      const filter = this.occlusionFilters.get(entityId);
      if (filter) {
        filter.disconnect();
        this.occlusionFilters.delete(entityId);
      }
      // Reconnect active instance to remove filter from signal chain
      this.reconnectInstance(entityId);
    }
  }

  /**
   * Reconnect an active instance's audio graph (used when occlusion filter is added/removed).
   */
  private reconnectInstance(entityId: string): void {
    const key = this.instanceKey(entityId);
    const instance = this.instances.get(key);
    if (instance) this.rerouteInstance(instance);
  }

  private rerouteInstance(instance: AudioInstance): void {
    if (!instance.isPlaying || !instance.source) return;
    const { entityId } = instance;
    const bus = this.busFor(instance.bus);

    // Disconnect existing chain from gain onward (including occlusion filter)
    instance.gainNode.disconnect();
    instance.pannerNode?.disconnect();
    const occlusionFilter = this.occlusionFilters.get(entityId);
    try { occlusionFilter?.disconnect(); } catch { /* may not be connected */ }

    // Rebuild: gain → [panner] → [occlusionFilter] → busGainNode
    if (instance.pannerNode) {
      const lastNode = instance.gainNode.connect(instance.pannerNode);
      if (occlusionFilter && this.occlusionEnabled.has(entityId)) {
        lastNode.connect(occlusionFilter).connect(bus.gainNode);
      } else {
        lastNode.connect(bus.gainNode);
      }
    } else {
      if (occlusionFilter && this.occlusionEnabled.has(entityId)) {
        instance.gainNode.connect(occlusionFilter).connect(bus.gainNode);
      } else {
        instance.gainNode.connect(bus.gainNode);
      }
    }
  }

  /**
   * Update occlusion state based on raycasting result.
   * Called from the physics event handler when a raycast result is received.
   */
  updateOcclusionState(entityId: string, occluded: boolean): void {
    if (!this.occlusionEnabled.has(entityId)) return;

    const filter = this.occlusionFilters.get(entityId);
    if (!filter || !this.ctx) return;

    const now = this.ctx.currentTime;
    const targetFreq = occluded ? 500 : 5000; // Muffled vs clear
    filter.frequency.cancelScheduledValues(now);
    filter.frequency.setValueAtTime(filter.frequency.value, now);
    filter.frequency.linearRampToValueAtTime(targetFreq, now + 0.1);
  }

  /**
   * Get all entity IDs that have occlusion enabled and are currently playing.
   * Used by the play-tick system to issue raycasts for occlusion checks.
   */
  getOccludableEntities(): string[] {
    const result: string[] = [];
    for (const entityId of this.occlusionEnabled) {
      const instance = this.instances.get(entityId);
      if (instance?.isPlaying && instance.pannerNode) {
        result.push(entityId);
      }
    }
    return result;
  }

  /**
   * Get the spatial position of an audio source (for raycasting origin/target).
   */
  getSourcePosition(entityId: string): [number, number, number] | null {
    const instance = this.instances.get(entityId);
    if (!instance?.pannerNode) return null;
    return [
      instance.pannerNode.positionX.value,
      instance.pannerNode.positionY.value,
      instance.pannerNode.positionZ.value,
    ];
  }

  /**
   * Get the listener (camera) position for raycasting.
   */
  getListenerPosition(): [number, number, number] | null {
    const ctx = this.ctx;
    if (!ctx) return null;
    const listener = ctx.listener;
    if (listener.positionX) {
      return [listener.positionX.value, listener.positionY.value, listener.positionZ.value];
    }
    return null;
  }

  /**
   * Check if occlusion is enabled for an entity.
   */
  isOcclusionEnabled(entityId: string): boolean {
    return this.occlusionEnabled.has(entityId);
  }

  /**
   * Update occlusion with a graduated amount (0.0 = clear, 1.0 = fully occluded).
   * Adjusts lowpass frequency and Q value for realistic wall transmission.
   */
  updateOcclusionAmount(entityId: string, amount: number): void {
    if (!this.occlusionEnabled.has(entityId)) return;

    const filter = this.occlusionFilters.get(entityId);
    if (!filter || !this.ctx) return;

    // Same non-finite hole as `setMusicIntensity`, and this one has a live
    // caller: `physicsEvents` derives the amount as `1 - distance/total` off a
    // raycast payload, and every comparison it guards with fails for NaN. A NaN
    // here becomes a NaN frequency and `linearRampToValueAtTime` throws out of
    // an event hub that has no catch.
    const clamped = clampFinite(amount, NORMALIZED_RANGE.min, NORMALIZED_RANGE.max, NORMALIZED_RANGE.fallback);
    const now = this.ctx.currentTime;

    // Frequency: 5000 Hz (clear) to 200 Hz (fully occluded) — exponential interpolation
    const targetFreq = 5000 * Math.pow(200 / 5000, clamped);
    filter.frequency.cancelScheduledValues(now);
    filter.frequency.setValueAtTime(filter.frequency.value, now);
    filter.frequency.linearRampToValueAtTime(targetFreq, now + 0.05);

    // Q: 1.0 (clear) to 4.0 (fully occluded) — resonant muffling
    const targetQ = 1.0 + 3.0 * clamped;
    filter.Q.value = targetQ;

  }

  // --- Audio Snapshots ---

  /**
   * Save a snapshot of current bus states.
   * Calls ensureContext() so buses are initialized even if no audio has played yet.
   */
  saveSnapshot(name: string, crossfadeDurationMs: number = 1000): AudioSnapshot {
    this.ensureContext();
    const busStates: Record<string, { volume: number; muted: boolean }> = {};
    for (const [busName, bus] of this.buses) {
      busStates[busName] = { volume: bus.volume, muted: bus.muted };
    }
    const snapshot: AudioSnapshot = { name, busStates, crossfadeDurationMs };
    this.snapshots.set(name, snapshot);
    return snapshot;
  }

  /**
   * Load a snapshot, crossfading bus states over the specified duration.
   * Calls ensureContext() so buses are initialized even if no audio has played yet.
   */
  loadSnapshot(name: string, durationMs?: number): boolean {
    const snapshot = this.snapshots.get(name);
    if (!snapshot) return false;

    const ctx = this.ensureContext();

    const duration = (durationMs ?? snapshot.crossfadeDurationMs) / 1000;
    const now = ctx.currentTime;

    // First, update stored state for all buses in the snapshot
    for (const [busName, targetState] of Object.entries(snapshot.busStates)) {
      const bus = this.buses.get(busName);
      if (!bus) continue;
      bus.volume = targetState.volume;
      bus.muted = targetState.muted;
    }

    // Compute effective mute state respecting active solo rules
    const anySoloed = Array.from(this.buses.values()).some(
      (b) => b.name !== 'master' && b.soloed
    );
    for (const bus of this.buses.values()) {
      if (bus.name === 'master') {
        bus.effectiveMuted = bus.muted;
      } else {
        bus.effectiveMuted = bus.muted || (anySoloed && !bus.soloed);
      }
    }

    // Now ramp gains using effective mute state (respects solo rules)
    for (const [busName, targetState] of Object.entries(snapshot.busStates)) {
      const bus = this.buses.get(busName);
      if (!bus) continue;

      const targetGain = bus.effectiveMuted ? 0 : targetState.volume;
      bus.gainNode.gain.cancelScheduledValues(now);
      bus.gainNode.gain.setValueAtTime(bus.gainNode.gain.value, now);
      bus.gainNode.gain.linearRampToValueAtTime(targetGain, now + duration);
    }

    return true;
  }

  /**
   * Delete a snapshot by name.
   */
  deleteSnapshot(name: string): boolean {
    return this.snapshots.delete(name);
  }

  /**
   * Get a snapshot by name.
   */
  getSnapshot(name: string): AudioSnapshot | undefined {
    return this.snapshots.get(name);
  }

  /**
   * List all snapshot names.
   */
  listSnapshots(): string[] {
    return Array.from(this.snapshots.keys());
  }

  // --- Loop Point Detection ---

  /**
   * Analyze an audio buffer to find optimal loop points.
   * Uses zero-crossing analysis to find points where the waveform crosses zero,
   * then scores candidates based on waveform similarity at start/end points.
   */
  detectLoopPoints(assetId: string, options?: {
    maxResults?: number | undefined;
    minLoopDuration?: number | undefined;
  }): LoopPoint[] {
    const buffer = this.buffers.get(assetId);
    if (!buffer) return [];
    return detectLoops(buffer, options);
  }
}

export const audioManager = new AudioManager();
