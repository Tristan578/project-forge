/**
 * The per-entity data Play reads from the browser store, taken from a scene file (#10563).
 *
 * The engine holds all of this too, but reports it only for the entity that is
 * selected. Until each entity had been clicked, Play in a reopened project ran no
 * scripts, and the win check found no win condition.
 *
 * Read a scene only after the engine has accepted it. The engine checks the file's size,
 * entity count and types, and refuses the whole file if any of them is wrong; nothing
 * here repeats that. Leaving out an entry that cannot be used covers only the browser's
 * copy: a component this build does not know, or a value its parser cannot read, does not
 * cost the rest. Values go through the parsers that read the engine's own events, so a
 * loaded scene and a selected entity give the store the same shapes.
 */
import { parseEmittedGameComponent } from '@/lib/engine/gameComponentWire';
import { parseGameCameraWire } from '@/lib/game/gameCameraPayload';
import { defaultPhysics2dData, parsePhysics2dWire } from '@/lib/physics/physics2dPayload';
import { parseSkeletonWire2d } from '@/lib/skeleton2d/skeletonPayload';
import { parseTilemapWire } from '@/lib/sprite/sprite2dPayload';
import type {
  GameCameraData, GameComponentData, Physics2dData, ScriptData, SkeletonData2d, TilemapData,
} from '@/stores/slices/types';

type Fields = Record<string, unknown>;

/** The store fields a scene load replaces. */
export interface ScenePlayData {
  allScripts: Record<string, ScriptData>;
  allGameComponents: Record<string, GameComponentData[]>;
  allGameCameras: Record<string, GameCameraData>;
  activeGameCameraId: string | null;
  physics2d: Record<string, Physics2dData>;
  physics2dEnabled: Record<string, boolean>;
  tilemaps: Record<string, TilemapData>;
  skeletons2d: Record<string, SkeletonData2d>;
  /** Always null here: they describe the selected entity, and a load selects nothing. */
  primaryScript: ScriptData | null;
  primaryGameComponents: GameComponentData[] | null;
}

/** Names that would change an object's prototype, or read as inherited, when used as a key. */
const UNSAFE_IDS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

const isObject = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Only `true` turns a script on, so a remix's `false` stays and a damaged flag never runs code. */
function readScript(value: unknown): ScriptData | null {
  if (!isObject(value) || typeof value.source !== 'string') return null;
  return {
    source: value.source,
    enabled: value.enabled === true,
    template: typeof value.template === 'string' ? value.template : null,
  };
}

function readComponents(value: unknown): GameComponentData[] | null {
  if (!isObject(value) || !Array.isArray(value.components)) return null;
  const components = Array.from(value.components, parseEmittedGameComponent)
    .filter((component) => component !== null);
  return components.length > 0 ? components : null;
}

/** The engine fills a field the file leaves out with its default, and so does this. */
function readPhysics2d(value: unknown): Physics2dData | null {
  if (!isObject(value)) return null;
  // The parser wants an id, because it reads events. The caller already has it.
  const parsed = parsePhysics2dWire({ ...value, entityId: 'entity' });
  return parsed && { ...defaultPhysics2dData(), ...parsed.data };
}

const camelCase = (key: string) => key.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());

/**
 * A scene file nests the camera's settings under the name of its mode, in the engine's
 * spelling: `{ mode: { FirstPerson: { eye_height } }, target_entity }`. Events send
 * `{ mode: 'firstPerson', eyeHeight, targetEntity }` (`GameCameraMode::to_flat` in
 * `engine/src/core/game_camera.rs`).
 */
function readCamera(value: unknown): GameCameraData | null {
  if (!isObject(value) || !isObject(value.mode)) return null;
  const [variant, settings] = Object.entries(value.mode)[0] ?? [];
  if (variant === undefined || !isObject(settings)) return null;
  return parseGameCameraWire({
    ...Object.fromEntries(Object.entries(settings).map(([key, setting]) => [camelCase(key), setting])),
    mode: variant.charAt(0).toLowerCase() + variant.slice(1),
    targetEntity: value.target_entity,
  });
}

/**
 * @param scene A parsed scene file, or null for an empty scene.
 * @returns A value for every field, so that nothing of the previous scene stays.
 */
export function readPlayDataFromSceneData(scene: unknown): ScenePlayData {
  const data: ScenePlayData = {
    allScripts: {}, allGameComponents: {}, allGameCameras: {}, activeGameCameraId: null,
    physics2d: {}, physics2dEnabled: {}, tilemaps: {}, skeletons2d: {},
    primaryScript: null, primaryGameComponents: null,
  };
  const entities = isObject(scene) && Array.isArray(scene.entities) ? scene.entities : [];
  for (const entity of entities) {
    if (!isObject(entity)) continue;
    const { entityId } = entity;
    if (typeof entityId !== 'string' || entityId === '' || UNSAFE_IDS.has(entityId)) continue;

    /** Store what `read` makes of one field. A value that breaks its parser is left out. */
    const keep = <T>(into: Record<string, T>, value: unknown, read: (value: unknown) => T | null) => {
      if (value === undefined || value === null) return;
      try {
        const result = read(value);
        if (result !== null) into[entityId] = result;
      } catch {
        // Not the declared shape.
      }
    };

    keep(data.allScripts, entity.scriptData, readScript);
    keep(data.allGameComponents, entity.gameComponents, readComponents);
    keep(data.allGameCameras, entity.gameCameraData, readCamera);
    if (entity.activeGameCamera === true) data.activeGameCameraId = entityId;
    keep(data.physics2d, entity.physics2dData, readPhysics2d);
    if (Object.hasOwn(data.physics2d, entityId)) data.physics2dEnabled[entityId] = entity.physics2dEnabled === true;
    keep(data.tilemaps, entity.tilemapData, parseTilemapWire);
    keep(data.skeletons2d, entity.skeleton2dData, parseSkeletonWire2d);
  }
  return data;
}
