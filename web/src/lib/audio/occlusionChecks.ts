/** Asks the engine what stands between the listener and each sound that walls can muffle. */
import { audioManager } from './audioManager';

const INTERVAL_MS = 250;

/**
 * @param dispatch Sends a command to the engine. It answers with an event of its own.
 * @returns Call it for every frame. It asks four times a second.
 */
export function createOcclusionChecks(dispatch: (command: string, payload: unknown) => unknown): () => void {
  let last = 0;
  return () => {
    const now = performance.now();
    if (now - last < INTERVAL_MS) return;
    last = now;
    const entityIds = audioManager.getOccludableEntities();
    const origin = audioManager.getListenerPosition();
    if (!origin) return;
    for (const entityId of entityIds) {
      const source = audioManager.getSourcePosition(entityId);
      if (!source) continue;
      const offset = [source[0] - origin[0], source[1] - origin[1], source[2] - origin[2]];
      const distance = Math.hypot(...offset);
      if (distance < 0.01) continue;
      try {
        dispatch('raycast_query', {
          requestId: `audio_occlusion:${entityId}:${distance}`,
          origin,
          direction: offset.map((part) => part / distance),
          maxDistance: distance,
        });
      } catch {
        // The next check asks again.
      }
    }
  };
}
