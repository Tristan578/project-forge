/** The maps a creator can choose, in the names that a finished texture job uses for them. */
export const TEXTURE_MAPS = ['albedo', 'normal', 'metallic_roughness', 'emissive', 'ao'] as const;
export type TextureMap = (typeof TEXTURE_MAPS)[number];

/**
 * The same choice in the names that `POST /api/generate/texture` takes. It has two for
 * metallic_roughness, and none for the albedo, which cannot be left out there.
 */
export function toGenerateMaps(maps: readonly TextureMap[]): Record<string, boolean> {
  return {
    normal: maps.includes('normal'),
    roughness: maps.includes('metallic_roughness'),
    metallic: maps.includes('metallic_roughness'),
    emissive: maps.includes('emissive'),
    ao: maps.includes('ao'),
  };
}
