// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { decodePng, type DecodedImage } from '@/lib/sprites/decodePng';
import { pngOf } from '@/lib/sprites/__tests__/makePng';
import { parsePixelArt } from '../asepriteDraw';
import { pixelArtFromImage } from '../asepriteReference';

const convert = (file: Buffer, width = 32, height = 32, maxColors = 32) =>
  pixelArtFromImage((decodePng(file, 2048) as { image: DecodedImage }).image, { width, height, maxColors });
/** The picture as rows of its colours, `......` where it is transparent. */
const rows = (art: NonNullable<ReturnType<typeof convert>>) => Array.from({ length: art.height }, (_, y) =>
  art.frames[0].slice(y * art.width, (y + 1) * art.width).map((index) => (index ? art.palette[index - 1] : '......')));

describe('pixelArtFromImage', () => {
  it.each([32, 16, 2, 1])('makes a 32 x 32 sprite of at most %i colours, which the bridge accepts', (maxColors) => {
    const photo = pngOf(200, 200, (x, y) => `#${[x, y, (x * y) % 256].map((v) => v.toString(16).padStart(2, '0')).join('')}ff`);
    const art = convert(photo, 32, 32, maxColors)!;
    expect(parsePixelArt(art)).toEqual(art);
    expect([art.width, art.height, art.frames[0].length]).toEqual([32, 32, 1024]);
    expect(art.palette.length).toBeLessThanOrEqual(maxColors);
    // Each colour of the palette is used, and nothing in an opaque picture is transparent.
    expect(new Set(art.frames[0])).toEqual(new Set(art.palette.map((_, i) => i + 1)));
    expect(convert(photo, 32, 32, maxColors)).toEqual(art);
  });

  it('keeps the colours of a picture that has few, and the place of each pixel', () => {
    const art = convert(pngOf(4, 4, (x, y) => (x < 2 ? '#ff0000ff' : y < 2 ? '#00ff00ff' : '#0000ffff')), 2, 2)!;
    expect(rows(art)).toEqual([['ff0000', '00ff00'], ['ff0000', '0000ff']]);
  });

  it('keeps the proportions, with the picture in the middle', () => {
    const wide = convert(pngOf(8, 4, (x) => (x < 4 ? '#111111ff' : '#eeeeeeff')), 4, 4)!;
    const none = Array<string>(4).fill('......');
    const line = ['111111', '111111', 'eeeeee', 'eeeeee'];
    expect(rows(wide)).toEqual([none, line, line, none]);
    // A picture that is smaller than the sprite grows.
    const tall = convert(pngOf(1, 2, () => '#111111ff'), 4, 4)!;
    expect(rows(tall)).toEqual(Array(4).fill(['......', '111111', '111111', '......']));
  });

  it('leaves out what is transparent, also from the palette', () => {
    const art = convert(pngOf(2, 1, (x) => (x ? '#12345680' : '#ffffff7f')), 2, 1, 1)!;
    expect(rows(art)).toEqual([['......', '123456']]);
    expect(convert(pngOf(2, 2, () => '#ffffff00'))).toBeNull();
  });
});
