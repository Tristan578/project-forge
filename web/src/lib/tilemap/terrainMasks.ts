import type { AutotileRuleSet } from '@/stores/slices/types';

/**
 * What can lie around a cell. The number of each situation is the sum of `1 << i` over the
 * neighbors in it, as `terrain_bitmask` in `engine/src/core/tilemap.rs` counts them.
 */
const NEIGHBORS = {
  four: ['top', 'right', 'bottom', 'left'],
  eight: ['top', 'top right', 'right', 'bottom right', 'bottom', 'bottom left', 'left', 'top left'],
};

export interface TerrainSituation {
  mask: number;
  /** The neighbors that are the same terrain. */
  around: string[];
}

/** Every situation of a cell that a rule can describe: 16 with four neighbors, 47 with eight. */
export function terrainSituations(neighbors: AutotileRuleSet['neighbors']): TerrainSituation[] {
  const names = NEIGHBORS[neighbors];
  const situations: TerrainSituation[] = [];
  for (let mask = 0; mask < 1 << names.length; mask++) {
    const has = (bit: number) => (mask >> (bit % names.length)) % 2 === 1;
    // The engine counts a corner only between two sides that count.
    const isPossible = neighbors === 'four' || [1, 3, 5, 7].every((corner) => !has(corner) || (has(corner - 1) && has(corner + 1)));
    if (isPossible) situations.push({ mask, around: names.filter((_, bit) => has(bit)) });
  }
  return situations;
}
