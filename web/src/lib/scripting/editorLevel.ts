/**
 * Another scene of the project, while the editor plays it as a level (#10786). What the game
 * needs comes from its file. The editor's stores hold the scene that the author has open, and
 * nothing here writes to them.
 */
import { audioManager } from '@/lib/audio/audioManager';
import { parseSceneAudio } from '@/lib/audio/sceneAudioManifest';
import { buildSetGameCameraPayload } from '@/lib/game/gameCameraPayload';
import type { GameLevel, SessionScripts } from '@/lib/gameSession/gameSession';
import { loadProjectScenes, type SceneEntry } from '@/lib/scenes/sceneManager';
import { readPlayDataFromSceneData } from '@/lib/scenes/scenePlayData';
import { readSceneId } from '@/lib/scenes/sceneSetKeys';
import { emptySceneFile } from '@/lib/scenes/sceneValidation';
import { useEditorStore } from '@/stores/editorStore';
import type { GameCameraData } from '@/stores/slices/types';
import { handleLocalScriptCommand } from './localScriptCommands';
import { readSceneScripts } from './sceneScripts';
import type { Dispatch, ScriptGameState } from './scriptRunner';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** @returns The scene, `null` for the open one, or why it cannot be played. */
export function findEditorLevel(name: string): { level: GameLevel | null } | string {
  const { scenes, activeSceneId, projectId, projectType } = useEditorStore.getState();
  const wanted = scenes.find((scene) => scene.name === name) ?? scenes.find((scene) => scene.id === name);
  if (!wanted) {
    const names = scenes.slice(0, 10).map((scene) => `"${scene.name}"`).join(', ');
    return `There is no scene "${name.slice(0, 60)}" in this project.${names ? ` It has ${names}.` : ''}`;
  }
  if (wanted.id === activeSceneId) return { level: null };
  let stored: SceneEntry | undefined;
  try {
    stored = loadProjectScenes(projectId).scenes.find((scene) => scene.id === wanted.id);
  } catch (error) {
    // What this browser has stored is damaged. The game that runs does not need it.
    console.error('[Levels] The scenes of the project could not be read:', error);
  }
  if (!stored) return `The scene "${wanted.name}" could not be read.`;
  const scene = stored.data ?? emptySceneFile(wanted.name, projectType);
  const type = isRecord(scene.metadata) ? scene.metadata.projectType : undefined;
  if ((type === '2d' || type === '3d') && type !== projectType) {
    return `The scene "${wanted.name}" is ${type.toUpperCase()}, and this game is ${projectType.toUpperCase()}. A game cannot change between them.`;
  }
  return { level: { name: wanted.name, scene: { ...scene, sceneId: wanted.id } } };
}

/** @param send Gives a command to the engine. */
export function openEditorLevel({ name, scene }: GameLevel, send: Dispatch) {
  const data = readPlayDataFromSceneData(scene);
  const { scripts, tooLarge } = readSceneScripts(scene);
  const objects = (isRecord(scene) && Array.isArray(scene.entities) ? scene.entities : []).flatMap((entity: unknown) => (
    isRecord(entity) && typeof entity.entityId === 'string'
      ? [{ entityId: entity.entityId, name: typeof entity.name === 'string' ? entity.name : '', type: 'unknown' }] : []));
  // Scripts change them, and each run of the level begins with those of the file.
  let cameras: Record<string, GameCameraData> = {};
  const cameraId = data.activeGameCameraId;
  const setGameCamera = (entityId: string, camera: GameCameraData) => {
    cameras[entityId] = camera;
    send('set_game_camera', buildSetGameCameraPayload(entityId, camera));
  };

  const game: Omit<ScriptGameState, 'soundsPlaying' | 'localization'> = {
    scripts: () => scripts.map((script) => ({ ...script, enabled: true })),
    // The engine reports each type with its first frame.
    entities: () => objects,
    scenes: () => ({ current: name, all: useEditorStore.getState().scenes.map((entry) => entry.name) }),
    skeletons2d: () => data.skeletons2d,
    tilemaps: () => data.tilemaps,
    physics2d: () => data.physics2d,
  };
  const output: Pick<SessionScripts['output'], 'localCommand' | 'camera' | 'cameraShake'> = {
    localCommand: (command, payload) => handleLocalScriptCommand(command, payload, () => ({
      audio: audioManager,
      primaryId: null,
      activeGameCameraId: cameraId,
      allGameCameras: cameras,
      // A scene file does not hold these.
      spriteAnimators: {},
      animationStateMachines: {},
      setAdaptiveMusicIntensity: useEditorStore.getState().setAdaptiveMusicIntensity,
      setGameCamera,
      setSpriteAnimator: () => {},
      setAnimationStateMachine: () => {},
    })),
    camera: (change) => {
      if (cameraId !== null) setGameCamera(cameraId, { ...(cameras[cameraId] ?? { mode: 'thirdPersonFollow', targetEntity: null }), ...change });
    },
    cameraShake: (intensity, duration) => {
      if (cameraId !== null) send('camera_shake', { entityId: cameraId, intensity, duration });
    },
  };
  return {
    sceneId: readSceneId(scene),
    hasScripts: scripts.length > 0,
    tooLarge,
    allScripts: data.allScripts,
    objectIds: objects.map(({ entityId }) => entityId),
    components: data.allGameComponents,
    sounds: parseSceneAudio(JSON.stringify(scene)),
    begin: () => { cameras = { ...data.allGameCameras }; },
    game,
    output,
  };
}
