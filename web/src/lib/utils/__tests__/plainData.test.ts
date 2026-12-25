import { describe, it, expect } from 'vitest';
import { countPlainData } from '../plainData';

describe('countPlainData', () => {
  it.each([
    ['text', 'a', 1], ['nothing', undefined, 1], ['null', null, 1], ['a number', NaN, 1],
    ['a list', [1, [2, 3]], 5], ['an object', { a: 1, b: { c: true } }, 4], ['an object without a prototype', Object.create(null), 1],
  ])('counts %s', (_name, value, count) => {
    expect(countPlainData(value, 100)).toBe(count);
  });

  it('counts long text as several values, in lists and in names too', () => {
    expect(countPlainData('x'.repeat(250), 100)).toBe(3);
    expect(countPlainData(['x'.repeat(250)], 100)).toBe(4);
    expect(countPlainData({ ['x'.repeat(250)]: 1 }, 100)).toBe(4);
    expect(countPlainData('x'.repeat(10_000_000), 10_000)).toBeNull();
  });

  it('counts what another thread sent', () => {
    expect(countPlainData(structuredClone({ a: [1] }), 100)).toBe(3);
  });

  it.each([
    ['a port', () => new MessageChannel().port1], ['a stream', () => new ReadableStream()], ['a function', () => () => 1],
    ['a symbol', () => Symbol('a')], ['a bigint', () => BigInt(10)], ['a date', () => new Date()], ['a map', () => new Map()],
  ])('refuses %s, also inside a list', (_name, make) => {
    const value = make();
    expect(countPlainData(value, 100)).toBeNull();
    expect(countPlainData([{ value }], 100)).toBeNull();
  });

  it('refuses what is too large, too deep, or holds itself', () => {
    expect(countPlainData(Array.from({ length: 99 }, () => 1), 100)).toBe(100);
    expect(countPlainData(Array.from({ length: 100 }, () => 1), 100)).toBeNull();
    let deep: unknown = 1;
    for (let i = 0; i < 5000; i += 1) deep = [deep];
    expect(countPlainData(deep, 1e6)).toBeNull();
    const loop: unknown[] = [];
    loop.push(loop, loop);
    expect(countPlainData(loop, 1e4)).toBeNull();
  });
});
