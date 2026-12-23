/**
 * The per-entity data that Play and the AI tools read from the browser store, taken
 * from a scene file (#10563, #10574).
 *
 * The engine holds all of this too, but reports most of it only for the entity that is
 * selected. Until each entity had been clicked, Play in a reopened project ran no
 * scripts, the win check found no win condition, and an AI edit to a sprite started
 * from default values and overwrote its saved look.
 *
 * Read a scene only after the engine has accepted it. The engine checks the file's size,
 * entity count and types, and refuses the whole file if any of them is wrong; nothing
 * here repeats that. Leaving out an entry that cannot be used covers only the browser's
 * copy: a component this build does not know, or a value its parser cannot read, does not
 * cost the rest. Values go through the parsers that read the engine's own events, so a
 * loaded scene and a selected entity give the store the same shapes.
 */
import { parseEmittedGameComponents } from '@/lib/engine/gameComponentWire';
import { parseGameCameraWire } from '@/lib/game/gameCameraPayload';
import { defaultPhysics2dData, parseJoint2dWire, parsePhysics2dWire } from '@/lib/physics/physics2dPayload';
import { parseSkeletonWire2d } from '@/lib/skeleton2d/skeletonPayload';
import { parseSpriteWire, parseTilemapWire } from '@/lib/sprite/sprite2dPayload';
import type {
  GameCameraData, GameComponentData, Joint2dData, Physics2dData, ReverbZoneData, ScriptData, SkeletalAnimation2d,
  SkeletonData2d,  SpriteData, TerrainDataState, TilemapData,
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
  sprites: Record<string, SpriteData>;
  joints2d: Record<string, Joint2dData>;
  reverbZones: Record<string, ReverbZoneData>;
  reverbZonesEnabled: Record<string, boolean>;
  terrainData: Record<string, TerrainDataState>;
  /** Always empty here: the engine reports every clip that a scene restores once it has applied it. */
  skeletalAnimations2d: Record<string, SkeletalAnimation2d[]>;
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
  const components = parseEmittedGameComponents(isObject(value) ? value.components : null);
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
 * A scene file nests the settings of a camera mode or a joint type under its name, in
 * the engine's spelling: `{ FirstPerson: { eye_height } }`. Events send the name and
 * the settings side by side: `firstPerson`, `eyeHeight` (the `to_flat` functions in
 * `engine/src/core/game_camera.rs` and `physics_2d.rs`).
 */
function readVariant(value: unknown): { name: string; settings: Fields } | null {
  const [variant, settings] = isObject(value) ? Object.entries(value)[0] ?? [] : [];
  if (variant === undefined || !isObject(settings)) return null;
  return {
    name: variant.charAt(0).toLowerCase() + variant.slice(1),
    settings: Object.fromEntries(Object.entries(settings).map(([key, setting]) => [camelCase(key), setting])),
  };
}

function readCamera(value: unknown): GameCameraData | null {
  const mode = isObject(value) ? readVariant(value.mode) : null;
  if (!isObject(value) || !mode) return null;
  return parseGameCameraWire({ ...mode.settings, mode: mode.name, targetEntity: value.target_entity });
}

function readJoint2d(value: unknown): Joint2dData | null {
  const type = isObject(value) ? readVariant(value.joint_type) : null;
  if (!isObject(value) || !type) return null;
  return parseJoint2dWire({
    ...type.settings,
    entityId: 'entity',
    targetEntityId: value.target_entity_id,
    jointType: type.name,
    localAnchor1: value.local_anchor1,
    localAnchor2: value.local_anchor2,
  })?.data ?? null;
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function readReverbZone(value: unknown): ReverbZoneData | null {
  if (!isObject(value) || !isObject(value.shape)) return null;
  const { shape, preset, wetMix, decayTime, preDelay, blendRadius, priority } = value;
  const numbers = [wetMix, decayTime, preDelay, blendRadius, priority];
  if (typeof preset !== 'string' || !numbers.every(isNumber)) return null;
  const fields = { preset, wetMix, decayTime, preDelay, blendRadius, priority } as Omit<ReverbZoneData, 'shape'>;
  if (shape.type === 'sphere' && isNumber(shape.radius)) {
    return { ...fields, shape: { type: 'sphere', radius: shape.radius } };
  }
  if (shape.type !== 'box' || !Array.isArray(shape.size)) return null;
  const [x, y, z] = shape.size as unknown[];
  return isNumber(x) && isNumber(y) && isNumber(z) ? { ...fields, shape: { type: 'box', size: [x, y, z] } } : null;
}

function readTerrain(value: unknown): TerrainDataState | null {
  if (!isObject(value)) return null;
  const { noiseType, octaves, frequency, amplitude, heightScale, seed, resolution, size } = value;
  if (noiseType !== 'perlin' && noiseType !== 'simplex' && noiseType !== 'value') return null;
  const numbers = { octaves, frequency, amplitude, heightScale, seed, resolution, size };
  return Object.values(numbers).every(isNumber) ? { noiseType, ...numbers } as TerrainDataState : null;
}

/**
 * @param scene A parsed scene file, or null for an empty scene.
 * @returns A value for every field, so that nothing of the previous scene stays.
 */
export function readPlayDataFromSceneData(scene: unknown): ScenePlayData {
  const data: ScenePlayData = {
    allScripts: {}, allGameComponents: {}, allGameCameras: {}, activeGameCameraId: null,
    physics2d: {}, physics2dEnabled: {}, tilemaps: {}, skeletons2d: {},
    sprites: {}, joints2d: {}, reverbZones: {}, reverbZonesEnabled: {}, terrainData: {},
    skeletalAnimations2d: {},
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
    keep(data.sprites, entity.spriteData, parseSpriteWire);
    keep(data.joints2d, entity.joint2dData, readJoint2d);
    keep(data.reverbZones, entity.reverbZoneData, readReverbZone);
    if (Object.hasOwn(data.reverbZones, entityId)) data.reverbZonesEnabled[entityId] = entity.reverbZoneEnabled === true;
    keep(data.terrainData, entity.terrainData, readTerrain);
  }
  return data;
}
