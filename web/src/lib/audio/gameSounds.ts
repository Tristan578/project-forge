/**
 * The sounds of a running game: those with Autoplay start with Play, Pause holds every sound,
 * and Stop ends them all (#10673). If the browser blocks sound until a click or a key,
 * `audioManager` waits for one and the sounds that were started begin then.
 */
import { useEditorStore } from '@/stores/editorStore';
import type { AudioData } from '@/stores/slices/types';
import { audioManager, type AdaptiveMusicSnapshot } from './audioManager';
import { resetEntityAudioGraphForScene, setLateAudioReadyHandler } from './entityAudioGraph';

let running = false;
/** The music that its author set up. What a script sets up goes with the game. */
let ownTracks: AdaptiveMusicSnapshot[] = [];
/** Autoplay instances that were still waiting for their decoded buffer at Play. */
const pendingAutoplay = new Map<string, string>();

type Sounds = Readonly<Record<string, AudioData>>;

/** Those of the open scene, without what is left of deleted objects. */
function soundsOfOpenScene(): Sounds {
  const { entityAudio, sceneGraph } = useEditorStore.getState();
  return Object.fromEntries(Object.entries(entityAudio).filter(([entityId]) => Object.hasOwn(sceneGraph.nodes, entityId)));
}

function begin(sounds: Sounds): void {
  pendingAutoplay.clear();
  for (const track of ownTracks) audioManager.playAdaptiveMusic(track.trackId);
  for (const [entityId, audio] of Object.entries(sounds)) {
    if (!audio.autoplay || !audio.assetId) continue;
    if (audioManager.getEntitySlots(entityId).includes('')) audioManager.play(entityId);
    else pendingAutoplay.set(entityId, audio.assetId);
  }
}

function startLateAudio(entityId: string, audio: AudioData): void {
  if (!running || !audio.autoplay || !audio.assetId || pendingAutoplay.get(entityId) !== audio.assetId) return;
  if (!audioManager.getEntitySlots(entityId).includes('')) return;
  pendingAutoplay.delete(entityId);
  audioManager.play(entityId);
}

function end(sounds: Sounds): void {
  pendingAutoplay.clear();
  audioManager.stopAll();
  audioManager.restoreAdaptiveMusic(ownTracks);
  // A script can have faded a sound out, or changed its speed.
  for (const [entityId, audio] of Object.entries(sounds)) {
    audioManager.setVolume(entityId, audio.volume);
    audioManager.setPitch(entityId, audio.pitch);
  }
}

/** Play has started, or goes on after a pause. */
export function startGameSounds(): void {
  if (running) {
    audioManager.resumeAll();
    return;
  }
  running = true;
  ownTracks = audioManager.captureAdaptiveMusic();
  setLateAudioReadyHandler(startLateAudio);
  begin(soundsOfOpenScene());
}

/**
 * The running game begins again, or goes to another level: end what plays, and start what has Autoplay.
 * @param sounds Those of the level, when it is not the open scene. They must be ready to play.
 */
export function restartGameSounds(sounds: Sounds = soundsOfOpenScene()): void {
  if (!running) return;
  end(sounds);
  begin(sounds);
}

/** Resume only an existing game, never one discarded at a scene/route boundary. */
export function resumeGameSounds(): void {
  if (running) audioManager.resumeAll();
}

export function pauseGameSounds(): void {
  if (running) audioManager.pauseAll();
}

export function stopGameSounds(): void {
  // Without this, opening the editor would end the preview of a sound.
  if (!running) return;
  running = false;
  setLateAudioReadyHandler(null);
  end(soundsOfOpenScene());
  ownTracks = [];
}

/**
 * The author has replaced the scene (or left the editor). In contrast to Stop,
 * never restore the outgoing scene's authored adaptive definitions. The Stop
 * acknowledgement can arrive later; no old late decode may start meanwhile.
 */
export function discardGameSounds(): void {
  // Only startGameSounds installs a handler; it is already null before the
  // first Play and after an ordinary Stop.
  const wasRunning = running;
  running = false;
  pendingAutoplay.clear();
  ownTracks = [];
  if (wasRunning) setLateAudioReadyHandler(null);
  audioManager.stopAll();
  audioManager.restoreAdaptiveMusic([]);
}

/** End the editor session, not a responsive canvas remount. Keep decoded asset cache. */
export function disposeEditorGameSounds(): void {
  discardGameSounds();
  resetEntityAudioGraphForScene();
}
