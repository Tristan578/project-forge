/**
 * The sounds of a running game: those with Autoplay start with Play, Pause holds every sound,
 * and Stop ends them all (#10673). If the browser blocks sound until a click or a key,
 * `audioManager` waits for one and the sounds that were started begin then.
 */
import { useEditorStore } from '@/stores/editorStore';
import { audioManager } from './audioManager';
import { syncEntityAudioInstance } from './entityAudioGraph';

let running = false;
/** The music that its author set up. What a script sets up goes with the game. */
let ownTracks: ReadonlySet<string> = new Set();

/** The objects that have a sound now. */
const soundsInScene = () => {
  const { entityAudio, sceneGraph } = useEditorStore.getState();
  return Object.entries(entityAudio).filter(([entityId, audio]) => audio.assetId && Object.hasOwn(sceneGraph.nodes, entityId));
};

/** Play has started, or goes on after a pause. */
export function startGameSounds(): void {
  if (running) {
    audioManager.resumeAll();
    return;
  }
  running = true;
  ownTracks = new Set(audioManager.getAdaptiveTracks());
  for (const trackId of ownTracks) audioManager.playAdaptiveMusic(trackId);
  for (const [entityId, audio] of soundsInScene()) {
    // After a scene was opened, a sound is only made ready when its object is selected.
    syncEntityAudioInstance(entityId, audio);
    if (audio.autoplay) audioManager.play(entityId);
  }
}

export function pauseGameSounds(): void {
  if (running) audioManager.pauseAll();
}

export function stopGameSounds(): void {
  // Without this, opening the editor would end the preview of a sound.
  if (!running) return;
  running = false;
  audioManager.stopAll();
  for (const trackId of audioManager.getAdaptiveTracks()) {
    if (!ownTracks.has(trackId)) audioManager.stopAdaptiveMusic(trackId);
  }
  // A script can have faded a sound out, or changed its speed.
  for (const [entityId, audio] of soundsInScene()) {
    audioManager.setVolume(entityId, audio.volume);
    audioManager.setPitch(entityId, audio.pitch);
  }
}
