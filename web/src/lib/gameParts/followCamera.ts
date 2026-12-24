/**
 * In Play, the camera follows the player unless the creator chose a camera (#10674).
 *
 * The engine's own camera is not part of a scene and is not restored by Stop, so this sets
 * it when Play starts and takes it away again, and the scene never changes.
 */
import { useEditorStore, getCommandDispatcher } from '@/stores/editorStore';
import { ownEntry } from '@/lib/chat/handlers/types';
import { resolveCameraEntityId } from '@/lib/game-creation/cameraResolution';
import type { SetGameCameraPayload } from '@/lib/game/gameCameraPayload';

/**
 * Behind and above the player, on the positive Z side. The engine moves the player along the
 * world's axes, so from here the right key goes right and the up key goes away from you. The
 * engine's own default is on the other side, where both are the wrong way round.
 */
const OFFSET: [number, number, number] = [0, 6, 9];

let following: string | null = null;

export function startFollowingPlayer(): void {
  const { sceneGraph, allGameComponents, allGameCameras, activeGameCameraId, projectType } = useEditorStore.getState();
  const dispatch = getCommandDispatcher();
  if (following || !dispatch || projectType === '2d') return;
  if (activeGameCameraId !== null || Object.keys(allGameCameras).length > 0) return;
  const entityId = resolveCameraEntityId(Object.values(sceneGraph.nodes));
  const targetEntity = Object.keys(sceneGraph.nodes).find((id) =>
    ownEntry(allGameComponents, id)?.some(({ type }) => type === 'characterController'));
  if (!entityId || !targetEntity) return;
  following = entityId;
  const payload: SetGameCameraPayload = {
    entityId, mode: 'thirdPersonFollow', targetEntity, offset: OFFSET, maxDistance: 20, damping: 5,
  };
  dispatch('set_game_camera', payload);
  dispatch('set_active_game_camera', { entityId });
}

export function stopFollowingPlayer(): void {
  if (!following) return;
  const entityId = following;
  following = null;
  const store = useEditorStore.getState();
  store.removeGameCamera(entityId);
  store.setActiveGameCameraId(null);
  // The editor's camera moves back to its own place only when something changes it.
  getCommandDispatcher()?.('orbit_camera', { deltaYaw: 0.0001 });
}
