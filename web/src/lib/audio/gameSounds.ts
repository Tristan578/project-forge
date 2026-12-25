/**
 * The sounds of a running game: those with Autoplay start with Play, and Stop ends every
 * sound (#10673). If the browser blocks sound until a click or a key, `audioManager` waits
 * for one and the sounds that were started begin then.
 */
import { useEditorStore } from '@/stores/editorStore';
import { audioManager } from './audioManager';

let running = false;

export function startGameSounds(): void {
  // Also called when a paused game goes on, which must not start sounds that have ended.
  if (running) return;
  running = true;
  const { entityAudio, sceneGraph } = useEditorStore.getState();
  for (const [entityId, audio] of Object.entries(entityAudio)) {
    if (audio.autoplay && audio.assetId && Object.hasOwn(sceneGraph.nodes, entityId)) audioManager.play(entityId);
  }
}

export function stopGameSounds(): void {
  // Without this, opening the editor would end the preview of a sound.
  if (!running) return;
  running = false;
  for (const entityId of Object.keys(audioManager.getPlayingStates())) {
    // The sound itself, and the layers on it.
    for (const slot of audioManager.getEntitySlots(entityId)) audioManager.stop(entityId, slot);
  }
  audioManager.cancelAllOneShots();
}
