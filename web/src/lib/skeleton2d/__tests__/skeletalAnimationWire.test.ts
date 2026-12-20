import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';

import { parseSkeletalAnimationWire2d, toEngineEasing2d } from '../skeletalAnimationWire';

const RUST_SOURCE = readFileSync(
  resolve(__dirname, '../../../../../engine/src/core/commands/sprites.rs'),
  'utf-8',
);

describe('skeletal animation wire (#10498)', () => {
  it('spells every store easing the way the engine add_keyframe2d arm matches it', () => {
    // The arm reads an unknown easing as linear, so a wrong spelling would
    // flatten the curve without any error.
    for (const easing of ['ease_in', 'ease_out', 'ease_in_out', 'step'] as const) {
      expect(RUST_SOURCE).toContain(`"${toEngineEasing2d(easing)}" =>`);
    }
    expect(toEngineEasing2d('linear')).toBe('linear');
  });

  it('reads the engine clip back into the store shape', () => {
    expect(
      parseSkeletalAnimationWire2d({
        name: 'walk',
        duration: 1.5,
        looping: false,
        tracks: {
          arm: [
            { time: 0, position: null, rotation: 45, scale: [2, 2], easing: 'step' },
            { time: 1, position: [1, 2], rotation: null, scale: null, easing: 'easeOut' },
          ],
        },
      }),
    ).toEqual({
      name: 'walk',
      duration: 1.5,
      looping: false,
      tracks: {
        arm: [
          { time: 0, position: undefined, rotation: 45, scale: [2, 2], easing: 'step' },
          { time: 1, position: [1, 2], rotation: undefined, scale: undefined, easing: 'ease_out' },
        ],
      },
    });
  });

  it('round-trips each easing through the engine spelling', () => {
    for (const easing of ['linear', 'ease_in', 'ease_out', 'ease_in_out', 'step'] as const) {
      const parsed = parseSkeletalAnimationWire2d({
        name: 'a',
        duration: 1,
        looping: true,
        tracks: { b: [{ time: 0, easing: toEngineEasing2d(easing) }] },
      });
      expect(parsed?.tracks.b?.[0]?.easing).toBe(easing);
    }
  });

  it('refuses a payload that is not a clip, and skips a malformed keyframe', () => {
    expect(parseSkeletalAnimationWire2d(null)).toBeNull();
    expect(parseSkeletalAnimationWire2d({ name: 'a', duration: 'x', looping: true })).toBeNull();
    const parsed = parseSkeletalAnimationWire2d({
      name: 'a',
      duration: 1,
      looping: true,
      tracks: { b: [{ time: 'soon' }, { time: 0.25, easing: 'linear' }] },
    });
    expect(parsed?.tracks.b).toEqual([
      { time: 0.25, position: undefined, rotation: undefined, scale: undefined, easing: 'linear' },
    ]);
  });

  it('keeps a bone named __proto__ as an own track', () => {
    const parsed = parseSkeletalAnimationWire2d(
      JSON.parse('{"name":"a","duration":1,"looping":true,"tracks":{"__proto__":[{"time":0,"easing":"linear"}]}}'),
    );
    expect(Object.hasOwn(parsed?.tracks ?? {}, '__proto__')).toBe(true);
  });
});
