/**
 * Sprite sheets, sprite animators, animation state machines and tilesets between
 * the store and the engine (#10559).
 *
 * The engine names the fields of the first three in snake_case
 * (`engine/src/core/sprite.rs`) and the store in camelCase. The engine refuses a
 * sheet or a state machine in the store's spelling. Tilesets are camelCase on both
 * sides. `__tests__/spriteAnimationWire.fixture.json` holds the engine's spelling
 * and is read by the Rust tests too.
 *
 * The panels get all four from the scene JSON when a scene is loaded. That JSON can
 * come from anyone: an entry that does not have the declared shape is left out. The
 * engine reports the first three only for an entity it has restored or copied.
 */

// Type-only, for the reason given in `sprite2dPayload.ts`.
import type {
  AnimationStateMachineData, AnimParamData, FrameRect, SliceMode, SpriteAnimatorData,
  SpriteAnimClip, SpriteSheetData, StateTransitionData, TileMetadata, TilesetData, TransitionCondition,
} from '@/stores/slices/types';

type Fields = Record<string, unknown>;

/** What a scene file says about 2D animation, in the shape the store keeps. */
export interface SceneSpriteAnimation {
  spriteSheets: Record<string, SpriteSheetData>;
  spriteAnimators: Record<string, SpriteAnimatorData>;
  animationStateMachines: Record<string, AnimationStateMachineData>;
  tilesets: Record<string, TilesetData>;
  /** Always null here: the tileset picked in the last scene means nothing in the next. */
  activeTilesetId: string | null;
}

// ---------------------------------------------------------------------------
// Store to engine
// ---------------------------------------------------------------------------

/** `Object.fromEntries` keeps a clip or state that is named `__proto__`. */
function mapValues<T, U>(record: Record<string, T>, convert: (value: T) => U): Record<string, U> {
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, convert(value)]));
}

function sliceModeToWire(mode: SliceMode): Fields {
  if (mode.type === 'manual') return { type: 'manual', regions: mode.regions };
  const { columns, rows, tileSize, padding, offset } = mode;
  return { type: 'grid', columns, rows, tile_size: tileSize, padding, offset };
}

/**
 * @param entityId Entity that gets the sheet.
 * @param data The sheet as the store keeps it.
 * @returns The payload of `set_sprite_sheet`.
 */
export function buildSetSpriteSheetPayload(entityId: string, data: SpriteSheetData): Fields {
  return {
    entityId,
    asset_id: data.assetId,
    slice_mode: sliceModeToWire(data.sliceMode),
    frames: data.frames,
    clips: mapValues(data.clips, (clip) => ({
      name: clip.name,
      frames: clip.frames,
      frame_durations: clip.frameDurations,
      looping: clip.looping,
      ping_pong: clip.pingPong,
    })),
  };
}

/**
 * @param entityId Entity that gets the state machine.
 * @param data The state machine as the store keeps it.
 * @returns The payload of `set_animation_state_machine`.
 */
export function buildSetAnimationStateMachinePayload(entityId: string, data: AnimationStateMachineData): Fields {
  return {
    entityId,
    states: data.states,
    transitions: data.transitions.map(({ fromState, toState, condition, duration }) => ({
      from_state: fromState,
      to_state: toState,
      condition,
      duration,
    })),
    current_state: data.currentState,
    parameters: data.parameters,
  };
}

// ---------------------------------------------------------------------------
// Scene file to store. Each reader throws on a shape it cannot use, and
// `readEntry` turns that into "leave it out".
// ---------------------------------------------------------------------------

function fail(): never {
  throw new TypeError('Not the declared shape.');
}

const object = (value: unknown): Fields =>
  (typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Fields : fail());
const text = (value: unknown): string => (typeof value === 'string' ? value : fail());
const textOrNull = (value: unknown): string | null => (value === null || value === undefined ? null : text(value));
const number = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : fail());
const flag = (value: unknown): boolean => (typeof value === 'boolean' ? value : fail());
const list = <T>(value: unknown, read: (item: unknown) => T): T[] =>
  (Array.isArray(value) ? value.map(read) : fail());
const pair = (value: unknown): [number, number] => {
  const [x, y, ...rest] = list(value, number);
  return y === undefined || rest.length > 0 ? fail() : [x, y];
};

function readFrame(value: unknown): FrameRect {
  const { index, x, y, width, height } = object(value);
  return { index: number(index), x: number(x), y: number(y), width: number(width), height: number(height) };
}

function readSliceMode(value: unknown): SliceMode {
  const mode = object(value);
  if (mode.type === 'manual') return { type: 'manual', regions: list(mode.regions, readFrame) };
  if (mode.type !== 'grid') return fail();
  return {
    type: 'grid',
    columns: number(mode.columns),
    rows: number(mode.rows),
    tileSize: pair(mode.tile_size),
    padding: pair(mode.padding),
    offset: pair(mode.offset),
  };
}

function readClip(value: unknown): SpriteAnimClip {
  const clip = object(value);
  const timing = object(clip.frame_durations);
  return {
    name: text(clip.name),
    frames: list(clip.frames, number),
    frameDurations: timing.type === 'uniform'
      ? { type: 'uniform', duration: number(timing.duration) }
      : { type: timing.type === 'perFrame' ? 'perFrame' : fail(), durations: list(timing.durations, number) },
    looping: flag(clip.looping),
    pingPong: flag(clip.ping_pong),
  };
}

function readSpriteSheet(value: unknown): SpriteSheetData {
  const sheet = object(value);
  return {
    assetId: text(sheet.asset_id),
    sliceMode: readSliceMode(sheet.slice_mode),
    frames: list(sheet.frames, readFrame),
    clips: mapValues(object(sheet.clips), readClip),
  };
}

function readSpriteAnimator(value: unknown): SpriteAnimatorData {
  const animator = object(value);
  return {
    spriteSheetId: text(animator.sprite_sheet_id),
    currentClip: textOrNull(animator.current_clip),
    frameIndex: number(animator.frame_index),
    playing: flag(animator.playing),
    speed: number(animator.speed),
  };
}

function readCondition(value: unknown): TransitionCondition {
  const condition = object(value);
  switch (condition.type) {
    case 'always':
      return { type: 'always' };
    case 'paramBool':
      return { type: 'paramBool', name: text(condition.name), value: flag(condition.value) };
    case 'paramTrigger':
      return { type: 'paramTrigger', name: text(condition.name) };
    case 'paramFloat': {
      const { op } = condition;
      if (op !== 'greater' && op !== 'less' && op !== 'equal') return fail();
      return { type: 'paramFloat', name: text(condition.name), op, threshold: number(condition.threshold) };
    }
    default:
      return fail();
  }
}

function readTransition(value: unknown): StateTransitionData {
  const transition = object(value);
  return {
    fromState: text(transition.from_state),
    toState: text(transition.to_state),
    condition: readCondition(transition.condition),
    duration: number(transition.duration),
  };
}

function readParameter(value: unknown): AnimParamData {
  const param = object(value);
  if (param.type === 'float') return { type: 'float', value: number(param.value) };
  if (param.type !== 'bool' && param.type !== 'trigger') return fail();
  return { type: param.type, value: flag(param.value) };
}

function readStateMachine(value: unknown): AnimationStateMachineData {
  const machine = object(value);
  return {
    states: mapValues(object(machine.states), text),
    transitions: list(machine.transitions, readTransition),
    currentState: text(machine.current_state),
    parameters: mapValues(object(machine.parameters), readParameter),
  };
}

function readTile(value: unknown): TileMetadata {
  const tile = object(value);
  const animation = tile.animation === null || tile.animation === undefined ? null : object(tile.animation);
  return {
    tileId: number(tile.tileId),
    name: textOrNull(tile.name),
    collision: flag(tile.collision),
    animation: animation && {
      frameIds: list(animation.frameIds, number),
      frameDuration: number(animation.frameDuration),
    },
  };
}

function readTileset(value: unknown): TilesetData {
  const tileset = object(value);
  return {
    assetId: text(tileset.assetId),
    name: textOrNull(tileset.name),
    tileSize: pair(tileset.tileSize),
    gridSize: pair(tileset.gridSize),
    spacing: number(tileset.spacing),
    margin: number(tileset.margin),
    tiles: list(tileset.tiles, readTile),
  };
}

/** One entity's part of {@link SceneSpriteAnimation}; null for what it does not have. */
export interface EntitySpriteAnimation {
  sheet: SpriteSheetData | null;
  animator: SpriteAnimatorData | null;
  machine: AnimationStateMachineData | null;
}

/**
 * @param entity An entity of a scene file, or the engine's `SPRITE_ANIMATION_CHANGED`
 *   payload, which names its fields the same way.
 * @returns Its sprite animation. Never throws.
 */
export function readEntitySpriteAnimation(entity: Fields): EntitySpriteAnimation {
  return {
    sheet: readEntry(entity.spriteSheetData, readSpriteSheet),
    animator: readEntry(entity.spriteAnimatorData, readSpriteAnimator),
    machine: readEntry(entity.animationStateMachineData, readStateMachine),
  };
}

function readEntry<T>(value: unknown, read: (value: unknown) => T): T | null {
  if (value === null || value === undefined) return null;
  try {
    return read(value);
  } catch {
    return null;
  }
}

/**
 * Read the 2D animation data and the tilesets of parsed, untrusted scene data.
 * Never throws.
 * @param sceneData A parsed scene file; anything else reads as a scene with none.
 * @returns A full replacement for the store's entries, so the last scene's are dropped.
 */
export function readSpriteAnimationFromSceneData(sceneData: unknown): SceneSpriteAnimation {
  const scene = readEntry(sceneData, object) ?? {};
  const entities = (Array.isArray(scene.entities) ? scene.entities : []).flatMap((entity: unknown) => {
    const fields = readEntry(entity, object);
    return typeof fields?.entityId === 'string' ? [{ id: fields.entityId, ...readEntitySpriteAnimation(fields) }] : [];
  });
  const byEntity = <T>(pick: (entity: EntitySpriteAnimation) => T | null): Record<string, T> =>
    Object.fromEntries(entities.flatMap((entity): [string, T][] => {
      const data = pick(entity);
      return data === null ? [] : [[entity.id, data]];
    }));

  // Keyed by each tileset's own id, as the engine does: the file's keys may differ.
  const tilesets = Object.values(readEntry(scene.tilesets, object) ?? {}).flatMap((value): [string, TilesetData][] => {
    const tileset = readEntry(value, readTileset);
    return tileset ? [[tileset.assetId, tileset]] : [];
  });

  return {
    spriteSheets: byEntity((entity) => entity.sheet),
    spriteAnimators: byEntity((entity) => entity.animator),
    animationStateMachines: byEntity((entity) => entity.machine),
    tilesets: Object.fromEntries(tilesets),
    activeTilesetId: null,
  };
}
