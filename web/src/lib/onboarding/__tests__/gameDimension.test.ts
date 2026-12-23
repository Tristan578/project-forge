import { describe, expect, it } from 'vitest';
import { dimensionFromDescription } from '../gameDimension';

describe('dimensionFromDescription (#10149)', () => {
  it.each([
    ['', '3d'],
    ['a quiet forest walk', '3d'],
    ['a 2D fighting game', '2d'],
    ['a space platformer with lasers', '2d'],
    ['Side-scroller with cats', '2d'],
    ['a sidescrolling adventure', '2d'],
    ['a top-down zelda', '2d'],
    ['top down racing', '2d'],
    ['a 3D platformer', '3d'],
    ['a first-person game with a top-down map', '3d'],
    ['a 2D game that looks like 3D', '2d'],
    ['collect 12dollars on oil platforms', '3d'],
  ])('%s -> %s', (text, dimension) => {
    expect(dimensionFromDescription(text)).toBe(dimension);
  });
});
