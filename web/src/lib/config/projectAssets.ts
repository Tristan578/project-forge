/**
 * Limits for the files stored with a project (#10565). Spec:
 * `specs/2026-12-22-project-assets.md`. Safe to import in the browser.
 */

const MB = 1024 * 1024;
const GB = 1024 * MB;

/** What a stored file is. A `data_texture` holds numbers, such as a normal map. */
export const PROJECT_ASSET_KINDS = ['model', 'texture', 'data_texture', 'audio', 'skybox'] as const;
export type ProjectAssetKind = (typeof PROJECT_ASSET_KINDS)[number];

export const PROJECT_ASSET_LIMITS = {
  /** Everything one person stores, by plan. */
  totalBytes: { starter: 500 * MB, hobbyist: 5 * GB, creator: 25 * GB, pro: 100 * GB },
  /** Everything one published game makes a visitor download. */
  publishedGameBytes: 250 * MB,
  filesPerProject: 2_000,
  /** The most the engine accepts for one file (`asset_import_guard.rs`). */
  fileBytes: 50 * MB,
  /** The most the engine accepts for a sky image (`apply_custom_skybox_requests`). */
  skyboxBytes: 10 * MB,
  /** The longest side of an image. A small file can hold an image that fills a visitor's memory. */
  imageSide: 8_192,
  /** All images inside one model together, in pixels: about 512 MB once decoded. */
  modelPixels: 2 * 8_192 * 8_192,
} as const;

/** The plan's limit; a plan this file does not know gets the smallest. */
export function projectAssetTotalLimit(tier: string): number {
  const limits: Record<string, number> = PROJECT_ASSET_LIMITS.totalBytes;
  return Object.hasOwn(limits, tier) ? limits[tier] : limits.starter;
}
