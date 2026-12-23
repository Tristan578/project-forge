/**
 * Which textures hold numbers and not colours (#10565).
 *
 * The engine decides this from the slot when a texture is imported. A texture that is put
 * back later has no slot, so its kind has to be known.
 */

/** Mirrors `is_srgb` in `apply_texture_load` (`engine/src/bridge/scene_io.rs`). */
export const DATA_TEXTURE_SLOTS = [
  'normal_map', 'depth_map', 'clearcoat_normal', 'clearcoat_roughness', 'metallic_roughness',
] as const;

export type TextureKind = 'texture' | 'data_texture';

export function textureKindForSlot(slot: string): TextureKind {
  return (DATA_TEXTURE_SLOTS as readonly string[]).includes(slot) ? 'data_texture' : 'texture';
}

const dataTextures = new Set<string>();
const DATA_TEXTURE_FIELD = new RegExp(`"(?:${DATA_TEXTURE_SLOTS.join('|')})_texture"\\s*:\\s*"([0-9a-f-]{36})"`, 'gi');

/** Remember which ids a scene uses for numbers. Takes the JSON as text, to avoid parsing it again. */
export function noteSceneTextures(sceneJson: string): void {
  for (const [, id] of sceneJson.matchAll(DATA_TEXTURE_FIELD)) dataTextures.add(id);
}

/** The kind of a texture in a scene that was opened, by its id. */
export function textureKindForId(assetId: string): TextureKind {
  return dataTextures.has(assetId) ? 'data_texture' : 'texture';
}
