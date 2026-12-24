import { describe, it, expect } from 'vitest';
import { createFrameAllowance } from '../scriptLimits';

describe('createFrameAllowance', () => {
  it('allows one frame at the start, and one more for each tick', () => {
    const allowance = createFrameAllowance(100);
    expect(allowance.take(150)).toBe(100);
    expect(allowance.take(1)).toBe(0);
    allowance.tick();
    expect(allowance.take(60)).toBe(60);
    expect(allowance.take(60)).toBe(40);
  });

  it.each([-1, -1e9, -Infinity, Infinity, NaN, 0, 0.5, undefined, null, '5', {}])('takes nothing for a count of %s, and gives nothing back', (count) => {
    const allowance = createFrameAllowance(100);
    expect(allowance.take(count as number)).toBe(0);
    expect(allowance.take(1000)).toBe(100);
    expect(allowance.take(count as number)).toBe(0);
    expect(allowance.take(1000)).toBe(0);
  });

  it('keeps what a slow worker is owed, and gives an idle one nothing extra', () => {
    const slow = createFrameAllowance(100);
    slow.take(100);
    for (let i = 0; i < 5; i += 1) slow.tick();
    expect(slow.take(1000)).toBe(500);

    const idle = createFrameAllowance(100);
    for (let i = 0; i < 50; i += 1) { idle.tick(); idle.tickDone(); }
    expect(idle.take(1000)).toBe(200);
  });

  it('can keep less for a slow worker, and says what is left', () => {
    const slow = createFrameAllowance(100, 4);
    for (let i = 0; i < 50; i += 1) slow.tick();
    expect(slow.left()).toBe(500);
    slow.take(480);
    expect(slow.left()).toBe(20);
  });

  it('does not let a worker that never answers save up without end, or earn by answering', () => {
    const silent = createFrameAllowance(100);
    for (let i = 0; i < 500; i += 1) silent.tick();
    expect(silent.take(1e6)).toBe(3100);
    for (let i = 0; i < 500; i += 1) silent.tickDone();
    expect(silent.take(1)).toBe(0);
  });
});
