import { expect, it } from 'vitest';
import type { TilemapData } from '@/stores/slices/types';
import { resizeTilemap } from '../resizeTilemap';

const MAP: TilemapData = {
  tilesetAssetId: 't', tileSize: [32, 32], mapSize: [2, 2], origin: 'TopLeft',
  layers: [
    { name: 'Ground', visible: true, opacity: 1, isCollision: true, tiles: [1, 2, 3, 4], collisionShapes: ['none', 'none', 'full', 'slopeLeft'] },
    { name: 'Plain', visible: true, opacity: 1, isCollision: false, tiles: [5, null, null, 6] },
  ],
};

it('keeps tiles and collision shapes in their cells when the map grows', () => {
  const { mapSize, layers } = resizeTilemap(MAP, 3, 2);
  expect(mapSize).toEqual([3, 2]);
  expect(layers[0]).toMatchObject({ tiles: [1, 2, null, 3, 4, null], collisionShapes: ['none', 'none', 'none', 'full', 'slopeLeft', 'none'] });
  expect(layers[1].tiles).toEqual([5, null, null, null, 6, null]);
  expect(layers[1]).not.toHaveProperty('collisionShapes');
});

it('drops what is outside when the map shrinks, and leaves its input alone', () => {
  const before = structuredClone(MAP);
  expect(resizeTilemap(MAP, 1, 3).layers[0]).toMatchObject({ tiles: [1, 3, null], collisionShapes: ['none', 'full', 'none'] });
  expect(MAP).toEqual(before);
});

it('fills in for a layer with fewer entries than cells', () => {
  const short = { ...MAP, layers: [{ ...MAP.layers[0], tiles: [1], collisionShapes: ['full' as const] }] };
  expect(resizeTilemap(short, 2, 3).layers[0]).toMatchObject({
    tiles: [1, null, null, null, null, null], collisionShapes: ['full', 'none', 'none', 'none', 'none', 'none'],
  });
});
