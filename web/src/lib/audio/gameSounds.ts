/**
 * The sounds of a running game: those with Autoplay start with Play, Pause holds every sound,
 * and Stop ends them all (#10673). If the browser blocks sound until a click or a key,
 * `audioManager` waits for one and the sounds that were started begin then.
 */
import { useEditorStore } from '@/stores/editorStore';
import type { AudioData } from '@/stores/slices/types';
import { audioManager } from './audioManager';
import { resolveAudioAssetId } from './entityAudioGraph';

let running = false;
/** The music that its author set up. What a script sets up goes with the game. */
let ownTracks: ReadonlySet<string> = new Set();

type Sounds = Readonly<Record<string, AudioData>>;

/** Those of the open scene, without what is left of deleted objects. */
function soundsOfOpenScene(): Sounds {
  const { entityAudio, sceneGraph } = useEditorStore.getState();
  return Object.fromEntries(Object.entries(entityAudio).filter(([entityId]) => Object.hasOwn(sceneGraph.nodes, entityId)));
}

function playThoseWithAutoplay(sounds: Sounds): void {
  for (const [entityId, audio] of Object.entries(sounds)) {
    if (audio.autoplay && audio.assetId) audioManager.play(entityId);
  }
}

function begin(sounds: Sounds): void {
  for (const trackId of ownTracks) audioManager.playAdaptiveMusic(trackId);
  playThoseWithAutoplay(sounds);
}

function end(sounds: Sounds): void {
  audioManager.stopAll();
  for (const trackId of audioManager.getAdaptiveTracks()) {
    if (!ownTracks.has(trackId)) audioManager.stopAdaptiveMusic(trackId);
  }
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
  ownTracks = new Set(audioManager.getAdaptiveTracks());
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

/** A sound of the project has arrived after Play was pressed: a game can be started before all are loaded. */
export function startLateSound(assetId: string): void {
  if (!running) return;
  playThoseWithAutoplay(Object.fromEntries(Object.entries(soundsOfOpenScene())
    .filter(([, audio]) => audio.assetId !== null && resolveAudioAssetId(audio.assetId) === assetId)));
}

export function pauseGameSounds(): void {
  if (running) audioManager.pauseAll();
}

export function stopGameSounds(): void {
  // Without this, opening the editor would end the preview of a sound.
  if (!running) return;
  running = false;
  end(soundsOfOpenScene());
}
