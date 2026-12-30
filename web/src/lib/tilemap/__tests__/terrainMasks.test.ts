import { describe, expect, it } from 'vitest';
import { terrainSituations } from '../terrainMasks';

describe('terrainSituations', () => {
  it('has the 16 masks of four neighbors', () => {
    const situations = terrainSituations('four');
    expect(situations.map(({ mask }) => mask)).toEqual(Array.from({ length: 16 }, (_, mask) => mask));
    expect(situations[6].around).toEqual(['right', 'bottom']);
  });

  it('has the 47 masks of eight neighbors that the engine can produce', () => {
    const situations = terrainSituations('eight');
    expect(situations).toHaveLength(47);
    const aroundOf = (mask: number) => situations.find((situation) => situation.mask === mask)?.around;
    expect(aroundOf(0)).toEqual([]);
    expect(aroundOf(7)).toEqual(['top', 'top right', 'right']);
    expect(aroundOf(193)).toEqual(['top', 'left', 'top left']);
    expect(aroundOf(255)).toHaveLength(8);
    // A corner without one of its two sides.
    expect(aroundOf(2)).toBeUndefined();
    expect(aroundOf(129)).toBeUndefined();
  });
});
