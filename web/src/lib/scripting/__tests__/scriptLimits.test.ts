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

  it('keeps what is on its way for one frame, and saves up no more', () => {
    const allowance = createFrameAllowance(100);
    for (let i = 0; i < 50; i += 1) allowance.tick();
    expect(allowance.left()).toBe(200);
    expect(allowance.take(180)).toBe(180);
    expect(allowance.left()).toBe(20);
  });
});
