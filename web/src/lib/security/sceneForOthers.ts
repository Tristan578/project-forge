/**
 * What a published game's scene may take with it to another person.
 *
 * A scene as the creator saved it also holds their own notes: the names of the files
 * they uploaded and the prompts they typed. Every route that gives a scene to someone
 * else goes through one of the two functions here (`sceneForOthersCoverage.test.ts`
 * fails otherwise):
 *
 * - `toPlayerScene` for someone who plays the game, who gets only what the engine reads.
 * - `toRemixScene` for someone who gets a copy to edit, who also needs the records of
 *   the assets, the prefabs and the music.
 *
 * What stays in both, because the game itself uses it: the names the creator gave to
 * objects, the text of scripts, and asset URLs. An object made from a model starts with
 * the name of its asset, so with a file name or the start of a prompt. `toRemixScene`
 * replaces that name too, unless a script may look the object up by it.
 *
 * `toRemixScene` copies fields it does not know. When you add scene data that can hold a
 * file name or a prompt, handle it here.
 */

import { readTouchConfig, TOUCH_CONTROLS_KEY } from '@/lib/play/touchLayout';
import { quarantineRemixedScripts, type QuarantineResult } from './remixSanitizer';

type Fields = Record<string, unknown>;

const isRecord = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const pick = (value: Fields, keys: readonly string[]): Fields =>
  Object.fromEntries(keys.filter((key) => Object.hasOwn(value, key)).map((key) => [key, value[key]]));

/**
 * The parts of a scene file that the player's engine reads (`SceneFile` in
 * engine/src/core/scene_file.rs; the play route's test compares the two). A list of what
 * to send, not of what to remove, because the editor keeps its own data in the
 * same object: the prefab library, the music arrangement, and whatever is added
 * next. Add a key here when the player starts to use it. The menus and HUDs have rules of
 * their own, and publishing applies them (`lib/play/playerGameUi.ts`). The controls for phones
 * are not the engine's: the player draws them, and gets what their reader knows.
 * `tilesets` is here for #10566, which adds it to the scene file.
 *
 * The list covers top-level keys only. A new field INSIDE an entity or a tileset is
 * sent, so check it for file names and prompts in `toPlayerScene`.
 */
const PLAYER_SCENE_KEYS = [
  'formatVersion', 'metadata', 'environment', 'ambientLight', 'inputBindings', 'postProcessing',
  'quality', 'audioBuses', 'entities', 'customWgslSource', 'tilesets',
] as const;

/**
 * An imported model repeats its file name in `assetRef.assetName`. The engine requires
 * that key and finds the asset by its id, so the name is emptied, not removed.
 */
const withoutAssetName = (assetRef: Fields): Fields => ({ ...assetRef, assetName: '' });

/** A tileset's optional name starts as its image's file name, and only labels editor panels. */
function withoutTilesetName(tileset: Fields): Fields {
  const { name: _name, ...rest } = tileset;
  return rest;
}

/**
 * The scene as a player may see it. It leaves out the `assets` list, which the engine
 * reads as an empty one. The ids of generated sounds, which start with part of the
 * prompt, stay: the game finds the sounds by them.
 */
export function toPlayerScene(sceneData: Fields): Fields {
  const scene = pick(sceneData, PLAYER_SCENE_KEYS);
  if (isRecord(scene.tilesets)) {
    scene.tilesets = Object.fromEntries(Object.entries(scene.tilesets).map(([id, tileset]) =>
      [id, isRecord(tileset) ? withoutTilesetName(tileset) : tileset]));
  }
  if (Object.hasOwn(sceneData, TOUCH_CONTROLS_KEY)) scene[TOUCH_CONTROLS_KEY] = readTouchConfig(sceneData);
  if (!Array.isArray(scene.entities)) return scene;
  return {
    ...scene,
    entities: scene.entities.map((entity: unknown) =>
      (isRecord(entity) && isRecord(entity.assetRef)
        ? { ...entity, assetRef: withoutAssetName(entity.assetRef) }
        : entity)),
  };
}

/** `AssetMetadata` in engine/src/core/asset_manager.rs. It refuses a scene that lacks one of these. */
const ASSET_KEYS = ['id', 'name', 'kind', 'fileSize', 'source'] as const;
/** `AssetSource`, the same. An asset can be loaded again from its `url`, so that stays. */
const ASSET_SOURCE_KEYS = ['type', 'filename', 'url', 'provider', 'prompt'] as const;
const PRIVATE_SOURCE_KEYS = ['filename', 'prompt'] as const;

const KIND_LABELS: Readonly<Record<string, string>> = { gltf_model: 'Model', texture: 'Texture', audio: 'Sound' };

/**
 * Fields that say which asset to use. They should hold an id, but the editor can put the
 * asset's name there (see `lib/audio/entityAudioGraph.ts`), as music clips always do.
 */
const ASSET_REFERENCE =
  /^(src|portrait|voiceAsset|sourceUrl|spriteSheetId|sprite_sheet_id|pickupSoundAsset|\w*asset_?id|\w*texture)$/i;
/** An imported Spine skeleton puts the path of an image file here, often without an extension. */
const TEXTURE_ID = /^texture_?id$/i;
/** Editor data that is saved as a JSON string: the game UI and the dialogue trees. */
const JSON_KEYS = ['gameUi', 'dialogue'] as const;
/** The names the editor gives to generated assets, which hold the prompt, and file names. */
const NAME_NOT_ID = /^((sfx|voice|music)-|(Generated|Model|Music|PixelArt|Sprite|SpriteSheet|Tileset)_)|^[^/:]+\.\w{2,5}$/;

/** Deeper than any real scene, and shallow enough not to overflow the stack. What is deeper is left out. */
const MAX_DEPTH = 256;

/**
 * New names for assets: "Sound 1" in place of the file name or prompt. The same old name
 * always gets the same new one, so a music clip that points at an asset by name still
 * finds it.
 */
function createRenamer(sceneData: Fields): {
  isAssetId: (id: string) => boolean;
  /** The id of the asset with this name, which finds it wherever a name does. */
  idOf: (name: unknown) => string | undefined;
  isEntityId: (id: unknown) => boolean;
  /** An object's name, with the asset's name it still starts with replaced. */
  objectName: (name: string, assetName: unknown) => string;
  rename: (name: string, kind?: unknown) => string;
  known: (name: unknown) => string | undefined;
} {
  const { assets, ...rest } = sceneData;
  const ids = new Set<string>();
  const idsByName = new Map<unknown, string>();
  for (const [id, asset] of isRecord(assets) ? Object.entries(assets) : []) {
    ids.add(id);
    if (isRecord(asset) && typeof asset.name === 'string') idsByName.set(asset.name, id);
  }
  const entities: unknown[] = Array.isArray(sceneData.entities) ? sceneData.entities : [];
  const entityIds = new Set(entities.map((entity) => (isRecord(entity) ? entity.entityId : undefined)));
  const scriptsMayFind = objectNamesInScripts(entities);
  // A remix of a remix can hold the label of an asset that was deleted since.
  const taken = labelsIn(rest);
  const labels = new Map<string, string>();
  const counts = new Map<string, number>();
  return {
    objectName: (name, assetName) => {
      if (typeof assetName !== 'string' || assetName === '' || scriptsMayFind(name)) return name;
      // Duplicating an object adds " (Copy)".
      if (name !== assetName && !name.startsWith(`${assetName} (`)) return name;
      const renamed = (labels.get(assetName) ?? 'Model') + name.slice(assetName.length);
      // `findByName("model")` did not find the object before, so it must not find it now.
      return ['Model', 'Object', 'Thing'].map((word) => renamed.replace(/^\w+/, word))
        .find((candidate) => !scriptsMayFind(candidate)) ?? renamed;
    },
    isAssetId: (id) => ids.has(id),
    idOf: (name) => idsByName.get(name),
    isEntityId: (id) => entityIds.has(id),
    known: (name) => (typeof name === 'string' ? labels.get(name) : undefined),
    rename: (name, kind) => {
      const existing = labels.get(name);
      if (existing !== undefined) return existing;
      const word = KIND_LABELS[String(kind)] ?? 'Asset';
      let count = (counts.get(word) ?? 0) + 1;
      while (taken.has(`${word} ${count}`)) count += 1;
      counts.set(word, count);
      labels.set(name, `${word} ${count}`);
      return `${word} ${count}`;
    },
  };
}

type Renamer = ReturnType<typeof createRenamer>;

/**
 * Each object's name is compared with each name that scripts look for, and the publisher
 * chooses how many there are of both, and how long they are. Above these limits, a name is
 * kept without comparing.
 */
const MAX_WANTED_NAMES = 200;
const MAX_NAME_LENGTH = 256;

/**
 * Whether a script in the scene may look an object up by its name, which it then has to
 * keep. `forge.scene.findByName` matches part of a name and ignores case. A script that
 * works out the name, goes through all of them, or reads the name of what it hit in 2D
 * (`otherEntityName`), may find any.
 */
function objectNamesInScripts(entities: readonly unknown[]): (objectName: string) => boolean {
  const wanted = new Set<string>();
  for (const entity of entities) {
    const source: unknown = isRecord(entity) && isRecord(entity.scriptData) ? entity.scriptData.source : null;
    if (typeof source !== 'string') continue;
    const calls = source.match(/\b(findByName(Exact)?|getEntities|getEntityName|otherEntityName)\b/g)?.length ?? 0;
    const literal = [...source.matchAll(/\bfindByName(?:Exact)?\(\s*(["'])([^"'\\\n]*)\1\s*\)/g)];
    for (const match of literal) wanted.add(match[2].toLowerCase());
    if (calls > literal.length || wanted.size > MAX_WANTED_NAMES) return () => true;
  }
  const parts = [...wanted];
  if (parts.some((part) => part.length > MAX_NAME_LENGTH)) return () => true;
  return (objectName) => {
    if (objectName.length > MAX_NAME_LENGTH) return true;
    const name = objectName.toLowerCase();
    return parts.some((part) => name.includes(part));
  };
}

function toRemixAsset(asset: unknown, { rename }: Renamer): unknown {
  if (!isRecord(asset)) return asset;
  const kept = pick(asset, ASSET_KEYS);
  if (typeof asset.name === 'string') kept.name = rename(asset.name, asset.kind);
  if (isRecord(asset.source)) {
    const source = pick(asset.source, ASSET_SOURCE_KEYS);
    for (const key of PRIVATE_SOURCE_KEYS) if (key in source) source[key] = '';
    kept.source = source;
  }
  return kept;
}

/** Copy the rest of the scene, with every reference to an asset by name renamed. */
function renameReferences(value: unknown, renamer: Renamer, depth = 0): unknown {
  if (depth > MAX_DEPTH) return null;
  if (Array.isArray(value)) return value.map((item) => renameReferences(item, renamer, depth + 1));
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, field]) => {
    if (key === 'assetRef' && isRecord(field)) return [key, withoutAssetName(field)];
    if (key === 'name' && typeof field === 'string' && isRecord(value.assetRef)) {
      return [key, renamer.objectName(field, value.assetRef.assetName)];
    }
    // A music clip is named after its asset until the creator renames it.
    if (key === 'name' && field === value.sourceUrl) return [key, renameReference(field, renamer, true)];
    if (TEXTURE_ID.test(key) && typeof field === 'string' && field !== '' && !renamer.isAssetId(field)) {
      return [key, renamer.idOf(field) ?? renamer.rename(field, 'texture')];
    }
    // A sprite can use the sheet of another object, by that object's id.
    if (/^sprite_?sheet_?id$/i.test(key) && renamer.isEntityId(field)) return [key, field];
    if (ASSET_REFERENCE.test(key) && !isRecord(field)) return [key, renameReference(field, renamer, key === 'sourceUrl')];
    // Tilesets are kept under the asset they belong to.
    if (key === 'tilesets' && isRecord(field)) {
      return [key, Object.fromEntries(Object.entries(field).map(([id, tileset]) =>
        [renameReference(id, renamer), renameReferences(isRecord(tileset) ? withoutTilesetName(tileset) : tileset, renamer, depth + 1)]))];
    }
    return [key, renameReferences(field, renamer, depth + 1)];
  }));
}

/**
 * @param byName Music clips find their sound by name. Everything else can use the id,
 * which also works in a tab that did not import the asset.
 */
function renameReference(reference: unknown, { idOf, known, rename }: Renamer, byName = false): unknown {
  const label = (byName ? undefined : idOf(reference)) ?? known(reference);
  if (label !== undefined) return label;
  // An asset that was deleted leaves its name behind.
  return typeof reference === 'string' && NAME_NOT_ID.test(reference) ? rename(reference) : reference;
}

function labelsIn(value: unknown): ReadonlySet<string> {
  try {
    return new Set(JSON.stringify(value).match(/\b(Model|Texture|Sound|Asset) \d+\b/g));
  } catch {
    // Too deep to be written. `renameReferences` cuts it.
    return new Set();
  }
}

/** Rename inside data saved as a JSON string. What cannot be read cannot be checked, so it is left out, as is what is nested deeper than `MAX_DEPTH`. */
function renameInJson(json: string, renamer: Renamer): string | null {
  try {
    return JSON.stringify(renameReferences(JSON.parse(json), renamer));
  } catch {
    return null;
  }
}

/**
 * The scene as another person may have it in a project of their own. Asset records keep
 * their ids and kinds, but lose file names and prompts, and scripts are turned off
 * (`quarantineRemixedScripts`).
 * @param sceneData The published scene; not mutated.
 */
export function toRemixScene(sceneData: Fields): QuarantineResult {
  const { assets, ...rest } = sceneData;
  const renamer = createRenamer(sceneData);
  const remix: Fields = {};
  // First, so that the references below find the new names.
  if (isRecord(assets)) {
    remix.assets = Object.fromEntries(Object.entries(assets).map(([id, asset]) => [id, toRemixAsset(asset, renamer)]));
  }
  Object.assign(remix, renameReferences(rest, renamer));
  for (const key of JSON_KEYS) {
    const data = remix[key];
    if (typeof data === 'string') remix[key] = renameInJson(data, renamer);
  }
  return quarantineRemixedScripts(remix);
}
