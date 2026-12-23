/**
 * Tier-based limits for project storage and entities.
 */

export const PROJECT_LIMITS = {
  starter: 3,
  hobbyist: 10,
  creator: 50,
  pro: Infinity,
} as const;

export const ENTITY_LIMITS = {
  starter: 50,
  hobbyist: 500,
  creator: 2000,
  pro: 10000,
} as const;

/**
 * What the scenes of one project can take (#10600). The same for every tier: they protect the
 * browsers that open the project, not a plan.
 */
export const SCENE_LIMITS = {
  scenes: 200,
  /** Vercel refuses a request above 4.5 MB. The rest is for the envelope. */
  bytesPerRequest: 4_400_000,
  /** All scenes in the list, each counted as often as it is listed: a browser that opens the project holds them all. */
  bytesListed: 50_000_000,
} as const;

/**
 * How much scene content a tier can store, with versions that no list names any more, or not
 * yet. A free account has it for all its projects together, a paid one for each project.
 */
export const SCENE_STORAGE_LIMITS = {
  starter: { bytes: 100_000_000, per: 'account' },
  hobbyist: { bytes: 100_000_000, per: 'project' },
  creator: { bytes: 100_000_000, per: 'project' },
  pro: { bytes: 100_000_000, per: 'project' },
} as const;

export type SceneStorageTier = keyof typeof SCENE_STORAGE_LIMITS;

/** What to tell an author who has reached it. */
export function describeSceneStorageLimit(tier: SceneStorageTier): string {
  const { bytes, per } = SCENE_STORAGE_LIMITS[tier];
  const size = `${bytes / 1_000_000} MB`;
  return per === 'account'
    ? `A free account can store ${size} of scenes in all its projects together. Make scenes smaller, delete projects that you do not need, or upgrade: a paid plan has ${size} for each project.`
    : `A project can store ${size} of scenes, and versions that you replaced in the last hour count, too. Make scenes smaller, delete some, or save again in an hour.`;
}

/**
 * How many games a tier may have published at once.
 *
 * This lived as an inline literal inside the publish route, where nothing that
 * quotes the limit to a user could reach it.
 */
export const PUBLISH_LIMITS = {
  starter: 1,
  hobbyist: 3,
  creator: 10,
  pro: 100,
} as const;
