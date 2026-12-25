import { describe, expect, it } from 'vitest';
import { createImageCheck, readImageSize } from '../images';

const text = (value: string) => [...value].map((character) => character.charCodeAt(0));
const big = (value: number, length: number) => Array.from({ length }, (_, i) => Math.floor(value / 256 ** (length - 1 - i)) % 256);
const little = (value: number, length: number) => big(value, length).reverse();
const chunk = (name: string, data: number[]) => [...big(data.length, 4), ...text(name), ...data, 0, 0, 0, 0];
const png = (width: number, height: number, ...more: number[][]) =>
  [0x89, ...text('PNG\r\n\x1a\n'), ...chunk('IHDR', [...big(width, 4), ...big(height, 4), 8, 6, 0, 0, 0]), ...more.flat(), ...chunk('IDAT', [1])];
const jpeg = (width: number, height: number) => [0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1, 0xff, 0xc4, 0, 3, 9, 0xff, 0xc2, 0, 11, 8, ...big(height, 2), ...big(width, 2), 1, 1, 1, 1];
const riff = (...chunks: [string, number[]][]) => [...text('RIFF'), 0, 0, 0, 0, ...text('WEBP'),
  ...chunks.flatMap(([name, data]) => [...text(name), ...little(data.length, 4), ...data, ...(data.length % 2 ? [0] : [])])];
const vp8x = (flags: number, width: number, height: number): [string, number[]] => ['VP8X', [flags, 0, 0, 0, ...little(width - 1, 3), ...little(height - 1, 3)]];
const frame = (left: number, width: number, height: number) => [0x2c, ...little(left, 2), 0, 0, ...little(width, 2), ...little(height, 2), 0, 2, 1, 0, 0];
const gif = (width: number, height: number, ...frames: number[][]) => [...text('GIF89a'), ...little(width, 2), ...little(height, 2), 0x80, 0, 0, 1, 2, 3, 4, 5, 6, 0x21, 0xf9, 1, 0, 0, ...frames.flat(), 0x3b];
const size = (type: string, bytes: number[]) => {
  const read = readImageSize(type, Uint8Array.from(bytes));
  return read && [read.width, read.height];
};

describe('readImageSize', () => {
  it.each<[string, string, number[], number[] | null]>([
    ['a PNG', 'png', png(30_000, 20), [30_000, 20]],
    ['an animated PNG', 'png', png(3, 4, chunk('acTL', [0, 0, 0, 2, 0, 0, 0, 0])), null],
    ['a JPEG', 'jpeg', jpeg(640, 480), [640, 480]],
    // What a decoder skips, and a reader that does not know it takes for a length that leads into a comment.
    ...[0x01, 0xd0, 0xd7, 0xd8, 0xd9, 0xda, 0x00].map((marker): [string, string, number[], null] => [
      `a JPEG that hides its size behind the marker ${marker.toString(16)}`, 'jpeg', [0xff, 0xd8, 0xff, marker, 0, 9, 0, 0, 0, 0, 0, 0, 0, ...jpeg(10, 10).slice(2)], null,
    ]),
    ['a JPEG with bytes between its parts', 'jpeg', [0xff, 0xd8, 1, 2, ...jpeg(10, 10).slice(2)], null],
    ['a JPEG with fill bytes', 'jpeg', [0xff, 0xd8, 0xff, 0xff, 0xff, ...jpeg(10, 10).slice(3)], [10, 10]],
    ['a WebP with loss', 'webp', riff(['VP8 ', [0, 0, 0, 0x9d, 1, 0x2a, ...little(320, 2), ...little(200, 2)]]), [320, 200]],
    ['a WebP without loss', 'webp', riff(['VP8L', [0x2f, ...little(99 + 49 * 0x4000, 4)]]), [100, 50]],
    ['a WebP that says less than its picture', 'webp', riff(vp8x(0, 10, 10), ['VP8 ', [0, 0, 0, 0x9d, 1, 0x2a, ...little(9000, 2), ...little(9000, 2)]]), [9000, 9000]],
    ['an animated WebP', 'webp', riff(vp8x(2, 10, 10)), null],
    ['a WebP with frames that it does not announce', 'webp', riff(vp8x(0, 10, 10), ['ANMF', [1, 2]]), null],
    ['a GIF', 'gif', gif(10, 20, frame(0, 10, 20)), [10, 20]],
    ['a GIF whose frame is larger than it says', 'gif', gif(1, 1, frame(5, 9000, 9000)), [9005, 9000]],
    ['an animated GIF', 'gif', gif(1, 1, frame(0, 1, 1), frame(0, 1, 1)), null],
    ['a PNG that calls itself a GIF', 'gif', png(1, 1), null],
    ['an image without a size', 'png', png(0, 1), null],
    ['another type', 'svg+xml', png(1, 1), null],
    ['nothing', 'jpeg', [], null],
  ])('of %s', (_name, type, bytes, expected) => {
    expect(size(type, bytes)).toEqual(expected);
  });

  it('comes to an end for every cut and every changed byte', () => {
    for (const [type, bytes] of [['png', png(5, 5)], ['jpeg', jpeg(5, 5)], ['webp', riff(vp8x(0, 5, 5), ['VP8 ', Array(12).fill(1)])], ['gif', gif(5, 5, frame(0, 5, 5))]] as const) {
      for (let i = 0; i < bytes.length; i += 1) {
        expect(() => size(type, bytes.slice(0, i))).not.toThrow();
        for (const value of [0, 255]) expect(() => size(type, bytes.with(i, value))).not.toThrow();
      }
    }
  });
});

describe('the images of a game', () => {
  const address = (bytes: number[], type = 'png') => `data:image/${type};base64,${Buffer.from(bytes).toString('base64')}`;

  it('are allowed by their content, not by their address', () => {
    const allows = createImageCheck();
    expect(allows(address(png(10, 10)))).toBe(true);
    for (const src of ['', 'https://example.com/a.png', address(png(10, 10), 'svg+xml'), 'data:image/png;base64,%%%', address(png(30_000, 30_000)), address(png(2049, 1))]) {
      expect(allows(src)).toBe(false);
    }
  });

  it('are limited in number, size and pixels, and one that is used twice counts once', () => {
    const many = createImageCheck();
    const small = Array.from({ length: 51 }, (_, i) => address(png(1, i + 1)));
    expect(small.filter(many)).toHaveLength(50);
    expect(many(small[0])).toBe(true);
    const large = createImageCheck();
    expect(Array.from({ length: 5 }, (_, i) => address(png(2048, 2048 - i))).filter(large)).toHaveLength(3);
    const heavy = createImageCheck();
    const megabytes = (count: number, i: number) => address([...png(1, i + 1), ...Array<number>(Math.floor(count * 1024 * 1024) - 100).fill(0)]);
    expect(heavy(megabytes(3, 0))).toBe(false);
    expect(Array.from({ length: 6 }, (_, i) => megabytes(1.9, i)).filter(heavy)).toHaveLength(5);
  });
});
