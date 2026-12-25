import { describe, it, expect } from 'vitest';
import {
  buildSetAnimationStateMachinePayload,
  buildSetSpriteSheetPayload,
  readSpriteAnimationFromSceneData,
} from '../spriteAnimationWire';
import wire from './spriteAnimationWire.fixture.json';

const EMPTY = {
  spriteSheets: {}, spriteAnimators: {}, animationStateMachines: {}, tilesets: {}, activeTilesetId: null,
};

const scene = {
  entities: [
    { entityId: 'hero', spriteSheetData: wire.gridSheet, spriteAnimatorData: wire.animator, animationStateMachineData: wire.stateMachine },
    { entityId: 'boss', spriteSheetData: wire.manualSheet },
    { entityId: 'rock' },
  ],
  tilesets: { 'dungeon-atlas': wire.tileset },
};

describe('readSpriteAnimationFromSceneData', () => {
  it('reads the engine spelling into the store spelling', () => {
    const read = readSpriteAnimationFromSceneData(scene);
    expect(Object.keys(read.spriteSheets)).toEqual(['hero', 'boss']);
    expect(read.spriteSheets.hero.sliceMode).toEqual({
      type: 'grid', columns: 4, rows: 2, tileSize: [16, 24], padding: [1, 2], offset: [3, 4],
    });
    expect(read.spriteSheets.hero.clips.idle).toEqual({
      name: 'idle', frames: [0, 1], frameDurations: { type: 'perFrame', durations: [0.25, 0.5] }, looping: false, pingPong: true,
    });
    expect(read.spriteAnimators).toEqual({
      hero: { spriteSheetId: 'hero', currentClip: 'run', frameIndex: 1, playing: true, speed: 1.5 },
    });
    expect(read.animationStateMachines.hero.currentState).toBe('standing');
    expect(read.tilesets).toEqual({ 'dungeon-atlas': wire.tileset });
  });

  // With the Rust test over the same fixture, this proves that the engine takes what the store sends.
  it('gives back the engine spelling when it is sent again', () => {
    const { spriteSheets, animationStateMachines } = readSpriteAnimationFromSceneData(scene);
    expect(buildSetSpriteSheetPayload('hero', spriteSheets.hero)).toEqual({ entityId: 'hero', ...wire.gridSheet });
    expect(buildSetSpriteSheetPayload('boss', spriteSheets.boss)).toEqual({ entityId: 'boss', ...wire.manualSheet });
    expect(buildSetAnimationStateMachinePayload('hero', animationStateMachines.hero))
      .toEqual({ entityId: 'hero', ...wire.stateMachine });
  });

  it.each([null, undefined, 'text', [], {}, { entities: {}, tilesets: [] }, { entities: [null, 3, {}] }])(
    'reads %j as a scene with none',
    (value) => expect(readSpriteAnimationFromSceneData(value)).toEqual(EMPTY),
  );

  it('leaves out entries of the wrong shape and keeps the others', () => {
    const read = readSpriteAnimationFromSceneData({
      entities: [
        { entityId: 'no-clips', spriteSheetData: { ...wire.gridSheet, clips: null } },
        { entityId: 'bad-clip', spriteSheetData: { ...wire.gridSheet, clips: { run: { name: 'run' } } } },
        { entityId: 'bad-mode', spriteSheetData: { ...wire.gridSheet, slice_mode: { type: 'other' } } },
        { entityId: 'bad-speed', spriteAnimatorData: { ...wire.animator, speed: '2' } },
        { entityId: 'bad-op', animationStateMachineData: {
          ...wire.stateMachine,
          transitions: [{ ...wire.stateMachine.transitions[0], condition: { type: 'paramFloat', name: 'speed', op: 'near', threshold: 1 } }],
        } },
        { entityId: 7, spriteSheetData: wire.gridSheet },
        { entityId: 'good', spriteSheetData: wire.gridSheet },
      ],
      tilesets: { a: { ...wire.tileset, gridSize: [8] }, b: null },
    });
    expect(Object.keys(read.spriteSheets)).toEqual(['good']);
    expect(read).toMatchObject({ spriteAnimators: {}, animationStateMachines: {}, tilesets: {} });
  });

  it('keys a tileset by its own id', () => {
    expect(Object.keys(readSpriteAnimationFromSceneData({ tilesets: { other: wire.tileset } }).tilesets))
      .toEqual(['dungeon-atlas']);
  });

  it('keeps ids and clip names that match object internals as plain entries', () => {
    const read = readSpriteAnimationFromSceneData(JSON.parse(
      `{"entities":[{"entityId":"__proto__","spriteAnimatorData":${JSON.stringify(wire.animator)}}]}`,
    ));
    expect(Object.keys(read.spriteAnimators)).toEqual(['__proto__']);
    expect(Object.getPrototypeOf(read.spriteAnimators)).toBe(Object.prototype);
  });
});
