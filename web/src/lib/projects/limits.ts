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
 * What the scenes of one project can take in the cloud (#10600). The same for every tier:
 * they protect the database and the browsers that open the project, not a plan.
 */
export const SCENE_LIMITS = {
  scenes: 200,
  /** Vercel refuses a request above 4.5 MB. The rest is for the envelope. */
  bytesPerRequest: 4_400_000,
  /** All scenes in the list, each counted as often as it is listed: a browser that opens the project holds them all. */
  bytesListed: 50_000_000,
  /** Everything stored, with versions that no list names any more, or not yet. */
  bytesStored: 100_000_000,
} as const;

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
