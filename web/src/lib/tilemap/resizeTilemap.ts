import type { TilemapData } from '@/stores/slices/types';

/**
 * Change the size of a map and keep each tile, with its collision shape, in its cell.
 * Cells outside the new size are dropped, and new cells are empty.
 */
export function resizeTilemap(tilemap: TilemapData, width: number, height: number): TilemapData {
  const [oldWidth, oldHeight] = tilemap.mapSize;
  const move = <T>(cells: readonly T[], empty: T): T[] => {
    const moved = new Array<T>(width * height).fill(empty);
    for (let y = 0; y < Math.min(height, oldHeight); y++) {
      for (let x = 0; x < Math.min(width, oldWidth); x++) {
        moved[y * width + x] = cells[y * oldWidth + x] ?? empty;
      }
    }
    return moved;
  };
  return {
    ...tilemap,
    mapSize: [width, height],
    layers: tilemap.layers.map((layer) => ({
      ...layer,
      tiles: move(layer.tiles, null),
      ...(layer.collisionShapes ? { collisionShapes: move(layer.collisionShapes, 'none') } : {}),
    })),
  };
}
