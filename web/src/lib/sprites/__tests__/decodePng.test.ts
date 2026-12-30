// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { decodePng, type DecodedImage } from '../decodePng';
import { makePng, pngOf } from './makePng';

const pixels = (file: Buffer) => {
  const { image } = decodePng(file, 64) as { image: DecodedImage };
  return Array.from({ length: image.height }, (_, y) => Array.from({ length: image.width }, (__, x) => image.pixel(x, y)));
};
const row = (file: Buffer) => pixels(file)[0];

describe('decodePng', () => {
  it.each([
    ['colour and opacity', { colorType: 6 }, [1, 2, 3, 4, 5, 6, 7, 8], [[1, 2, 3, 4], [5, 6, 7, 8]]],
    ['colour', { colorType: 2 }, [1, 2, 3, 5, 6, 7], [[1, 2, 3, 255], [5, 6, 7, 255]]],
    ['colour with one clear value', { colorType: 2, transparent: [0, 5, 0, 6, 0, 7] }, [1, 2, 3, 5, 6, 7], [[1, 2, 3, 255], [5, 6, 7, 0]]],
    ['colour, 16 bits', { colorType: 2, depth: 16 }, [255, 255, 0, 0, 128, 128, 0, 0, 0, 0, 0, 0], [[255, 0, 128, 255], [0, 0, 0, 255]]],
    ['grey', { colorType: 0 }, [9, 200], [[9, 9, 9, 255], [200, 200, 200, 255]]],
    ['grey and opacity', { colorType: 4 }, [9, 1, 200, 2], [[9, 9, 9, 1], [200, 200, 200, 2]]],
    ['grey, 1 bit', { colorType: 0, depth: 1 }, [0b0100_0000], [[0, 0, 0, 255], [255, 255, 255, 255]]],
    ['palette, 2 bits', { colorType: 3, depth: 2, palette: [1, 2, 3, 4, 5, 6, 7, 8, 9], transparent: [255, 0] }, [0b1001_0000], [[7, 8, 9, 255], [4, 5, 6, 0]]],
    ['palette, 8 bits', { colorType: 3, palette: [1, 2, 3, 4, 5, 6] }, [1, 0], [[4, 5, 6, 255], [1, 2, 3, 255]]],
    ['a colour outside its palette', { colorType: 3, palette: [1, 2, 3] }, [7, 0], [[0, 0, 0, 255], [1, 2, 3, 255]]],
  ])('reads %s', (_name, kind, bytes, expected) => {
    expect(row(makePng({ width: 2, height: 1, ...kind }, [[0, ...bytes]]))).toEqual(expected);
  });

  it('undoes each of the five filters', () => {
    const file = makePng({ width: 2, height: 5, colorType: 0 }, [
      [0, 10, 20],
      [1, 10, 20], // to the left
      [2, 10, 20], // above
      [3, 10, 250], // half of both
      [4, 1, 1], // Paeth
    ]);
    expect(pixels(file).map((line) => line.map(([value]) => value))).toEqual([[10, 20], [10, 30], [20, 50], [20, 29], [21, 30]]);
  });

  it('puts data together that is split over many parts', () => {
    const color = (x: number, y: number) => `#${(x * 16 + y).toString(16).padStart(2, '0')}4080ff`;
    const whole = pngOf(9, 9, color);
    const split = makePng({ width: 9, height: 9, split: 3 }, pixels(whole).map((line) => [0, ...line.flat()]));
    expect(pixels(split)).toEqual(pixels(whole));
  });

  it.each([
    ['another kind of file', Buffer.from('ffd8ffe000104a464946', 'hex'), /Only PNG/],
    ['nothing', Buffer.alloc(0), /Only PNG/],
    ['only a signature', pngOf(1, 1, () => '#000000ff').subarray(0, 8), /damaged/],
    ['a cut file', pngOf(40, 40, (x, y) => `#0${x % 10}0${y % 10}00ff`).subarray(0, 60), /damaged/],
    ['a picture without a size', makePng({ width: 0, height: 1 }, [[0]]), /damaged/],
    ['a depth that does not exist', makePng({ width: 1, height: 1, colorType: 2, depth: 4 }, [[0, 0, 0]]), /damaged/],
    ['a filter that does not exist', makePng({ width: 1, height: 1, colorType: 0 }, [[9, 0]]), /damaged/],
    ['too few rows', makePng({ width: 1, height: 3, colorType: 0 }, [[0, 1]]), /damaged/],
    ['more data than its size says', makePng({ width: 1, height: 1, colorType: 0 }, [[0, ...Array<number>(100_000).fill(0)]]), /damaged/],
    ['a huge picture', makePng({ width: 100_000, height: 100_000 }, [[0]]), /100000 x 100000.*limit is 64 x 64/],
    ['an interlaced picture', makePng({ width: 1, height: 1, interlace: 1 }, [[0, 0, 0, 0, 0]]), /Interlaced/],
  ])('refuses %s', (_name, file, message) => {
    expect(decodePng(file, 64)).toEqual({ ok: false, error: expect.stringMatching(message) });
  });

  it('is not slowed down by a file of many tiny parts', () => {
    const start = pngOf(1, 1, () => '#000000ff').subarray(0, -12);
    const empty = makePng({ width: 1, height: 1 }, []).subarray(-12);
    const many = Buffer.concat([start, Buffer.alloc(12 * 200_000, empty)]);
    const before = performance.now();
    expect(decodePng(many, 64).ok).toBe(true);
    expect(performance.now() - before).toBeLessThan(3000);
  });
});
