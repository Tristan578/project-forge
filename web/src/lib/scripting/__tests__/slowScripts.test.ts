import { describe, expect, it } from 'vitest';
import { createSlowScripts, LONGEST_UPDATE_MS, SLOW_WINDOW_MS, type SlowScript } from '../slowScripts';

/** Plays updates of a script, each `[how long it runs, how long until the next one begins]`. */
function play(updates: [number, number][], script = createSlowScripts()) {
  let now = 0;
  const found: SlowScript[] = script.tick(now);
  for (const [ms, span] of updates) {
    script.ran('a', ms);
    now += span;
    found.push(...script.tick(now));
  }
  return found;
}
const times = (count: number, ...updates: [number, number][]) => Array.from({ length: count }, () => updates).flat();
const isStopped = (found: SlowScript[]) => found.some((script) => script.isStopped);

describe('a slow script', () => {
  it('is stopped when it takes nearly all the time and leaves fewer than four updates a second', () => {
    expect(play(times(20, [250, 251]))).toEqual([{ entityId: 'a', isStopped: true, updatesPerSecond: expect.closeTo(3.98, 1) }]);
  });

  it('goes on at four updates a second, and its author hears of it once', () => {
    const found = play(times(200, [249, 250]));
    expect(found).toEqual([{ entityId: 'a', isStopped: false, updatesPerSecond: 4 }]);
  });

  it('goes on when something else takes more than a fifth of the time', () => {
    expect(isStopped(play(times(50, [799, 1000])))).toBe(false);
    expect(isStopped(play(times(50, [800, 1000])))).toBe(true);
  });

  it('is not judged before five seconds of play', () => {
    expect(play(times(SLOW_WINDOW_MS / 1000 - 1, [1000, 1000]))).toEqual([]);
    expect(isStopped(play(times(SLOW_WINDOW_MS / 1000, [1000, 1000])))).toBe(true);
  });

  it('is named by updates and callbacks together, but not for the time of another one', () => {
    const scripts = createSlowScripts();
    const found = scripts.tick(0);
    for (let now = 500; now <= 5000; now += 500) {
      // Ten fast callbacks do not excuse a slow update.
      scripts.ran('a', 380);
      for (let i = 0; i < 10; i += 1) scripts.ran('a', 5);
      scripts.ran('b', 1);
      found.push(...scripts.tick(now));
    }
    expect(found).toEqual([{ entityId: 'a', isStopped: true, updatesPerSecond: 2 }]);
  });

  it('is named from half of the time on', () => {
    expect(play(times(500, [49, 100]))).toEqual([]);
    expect(play(times(500, [50, 100]))).toHaveLength(1);
  });

  it('is found after at most three updates when each takes seconds', () => {
    expect(play(times(2, [4900, 4900]))).toEqual([]);
    expect(isStopped(play(times(3, [4900, 4900])))).toBe(true);
  });
});

describe('scripts that are slow only together', () => {
  /** Each script runs for its time in every update. */
  const together = (ms: Record<string, number>, span: number) => {
    const scripts = createSlowScripts();
    const found = scripts.tick(0);
    for (let now = span; now <= 30_000; now += span) {
      for (const [id, time] of Object.entries(ms)) scripts.ran(id, time);
      found.push(...scripts.tick(now));
    }
    return found;
  };

  it('are named once, the slowest first, and go on', () => {
    expect(together({ a: 100, b: 300, c: 200, d: 250, e: 100 }, 1000)).toEqual([{ entityId: 'b', others: ['d', 'c'], isStopped: false, updatesPerSecond: 1 }]);
  });

  it('are not named when they take less than half of the time, or the game runs smoothly', () => {
    expect(together({ a: 24, b: 24 }, 100)).toEqual([]);
    expect(together({ a: 6, b: 6 }, 20)).toEqual([]);
  });

  it('are not named beside one that is slow alone', () => {
    expect(together({ a: 60, b: 20 }, 100)).toEqual([{ entityId: 'a', isStopped: false, updatesPerSecond: 10 }]);
  });
});

describe('what is not a slow script', () => {
  const fast = times(600, [1, 16]);

  it.each<[string, [number, number][]]>([
    ['a computer that sleeps during an update', [[3_600_000, 3_600_000]]],
    ['a pause, or a tab in the background', [[1, 600_000]]],
    ['one long update', [[4900, 4900]]],
    ['a second of stutter', times(10, [100, 100])],
  ])('is %s', (_what, moment) => {
    expect(play([...fast, ...moment, ...fast])).toEqual([]);
    // Also at the very start, where nothing came before.
    expect(play([...moment, ...fast])).toEqual([]);
  });

  it('counts one update as no more than the longest', () => {
    // Two in one window are 4 of its 5 seconds, but the other updates are fast.
    expect(isStopped(play([[9000, 9000], [9000, 9000], ...fast]))).toBe(false);
    expect(LONGEST_UPDATE_MS * 2).toBeLessThan(SLOW_WINDOW_MS);
  });

  it('is one of the last game', () => {
    const scripts = createSlowScripts();
    play(times(4, [1000, 1000]), scripts);
    scripts.reset();
    expect(play(times(4, [1000, 1000]), scripts)).toEqual([]);
  });
});
