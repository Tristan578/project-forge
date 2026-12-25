import { describe, expect, it } from 'vitest';
import { isSameScene } from '../sceneContent';

describe('isSameScene', () => {
  const scene = { formatVersion: 3, entities: [{ entityId: 'a', name: 'A' }, { entityId: 'b', name: 'B' }] };

  it('does not mind the order of keys and entities, nor the empty UI that the engine writes', () => {
    expect(isSameScene(scene, { gameUi: null, entities: [{ name: 'B', entityId: 'b' }, { name: 'A', entityId: 'a' }], formatVersion: 3 })).toBe(true);
  });

  it('sees any other difference', () => {
    expect(isSameScene(scene, { ...scene, entities: scene.entities.slice(1) })).toBe(false);
    expect(isSameScene(scene, { ...scene, gameUi: '{}' })).toBe(false);
    expect(isSameScene(scene, null)).toBe(false);
    expect(isSameScene(null, null)).toBe(true);
  });
});
