/**
 * Which textures hold numbers and not colours (#10565).
 *
 * The engine decides this from the slot when a texture is imported. A texture that is put
 * back later has no slot, so its kind has to be known.
 */

/** The slots that `texture_slot_holds_colour` (`engine/src/core/asset_import_guard.rs`) leaves out. */
export const DATA_TEXTURE_SLOTS = [
  'normal_map', 'metallic_roughness', 'occlusion', 'depth_map', 'clearcoat', 'clearcoat_roughness', 'clearcoat_normal',
] as const;

export type TextureKind = 'texture' | 'data_texture';

export function textureKindForSlot(slot: string): TextureKind {
  return (DATA_TEXTURE_SLOTS as readonly string[]).includes(slot) ? 'data_texture' : 'texture';
}

const dataTextures = new Set<string>();
/** The fields of `MaterialData`, which a scene spells in camelCase. */
export const DATA_TEXTURE_FIELDS = DATA_TEXTURE_SLOTS.map((slot) =>
  `${slot}_texture`.replace(/_(.)/g, (_, letter: string) => letter.toUpperCase()));
const DATA_TEXTURE_FIELD = new RegExp(`"(?:${DATA_TEXTURE_FIELDS.join('|')})"\\s*:\\s*"([0-9a-f-]{36})"`, 'gi');

/** Remember which ids a scene uses for numbers. Takes the JSON as text, to avoid parsing it again. */
export function noteSceneTextures(sceneJson: string): void {
  for (const [, id] of sceneJson.matchAll(DATA_TEXTURE_FIELD)) dataTextures.add(id);
}

/** The kind of a texture in a scene that was opened, by its id. */
export function textureKindForId(assetId: string): TextureKind {
  return dataTextures.has(assetId) ? 'data_texture' : 'texture';
}
