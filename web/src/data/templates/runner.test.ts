/** @vitest-environment node */
import { describe, expect, it } from 'vitest';
import { RUNNER_TEMPLATE } from './runner';

type Position = [number, number, number];

/** The player's script against a synthetic one-move-per-frame transform report. */
function run(frameSeconds: number, frames: number): { track: Position[] } {
  let position: Position = [0, 1, 0];
  let next = position;
  let pressed: string | null = null;
  const forge = {
    getTransform: () => ({ position }),
    translate: (_id: string, x: number, y: number, z: number) => { next = [position[0] + x, position[1] + y, position[2] + z]; },
    input: { justPressed: (action: string) => action === pressed },
    physics: { applyImpulse: () => {} },
    state: { set: () => {} },
  };
  const onUpdate = new Function('forge', 'entityId', `${RUNNER_TEMPLATE.scripts.player.source}\nreturn onUpdate;`)(forge, 'player') as (dt: number) => void;
  const track: Position[] = [];
  for (let i = 0; i < frames; i += 1) {
    pressed = i === 1 ? 'move_left' : null;
    onUpdate(frameSeconds);
    position = next;
    track.push(position);
  }
  return { track };
}

describe('Endless Runner', () => {
  // At a second for each frame, x grew ninefold in each until the engine refused it (#10781).
  it.each([1 / 60, 0.1, 0.15, 0.25, 1])('reaches the next lane and stays in it with frames of %s s', (seconds) => {
    const { track } = run(seconds, 120);
    for (const [x] of track) {
      expect(x).toBeLessThanOrEqual(0);
      expect(x).toBeGreaterThanOrEqual(-2);
    }
    expect(track.at(-1)![0]).toBeCloseTo(-2, 1);
  });

  it('crosses distinct interior positions while moving forward at a 100 ms tick', () => {
    const { track } = run(0.1, 8);
    expect(track[1]![0]).toBeLessThan(-0.05);
    expect(track[1]![0]).toBeGreaterThan(-1.94);
    expect(track[2]![0]).toBeLessThan(track[1]![0] - 0.01);
    expect(track[2]![0]).toBeGreaterThan(-1.94);
    expect(track.at(-1)![0]).toBeCloseTo(-2, 1);
    track.forEach((position, i) => expect(position[2]).toBeCloseTo(-0.8 * (i + 1)));
  });

  it('goes on running while it changes lanes', () => {
    const { track } = run(1 / 60, 30);
    track.reduce((before, now) => {
      expect(now[2]).toBeLessThan(before[2]);
      return now;
    });
  });
});
