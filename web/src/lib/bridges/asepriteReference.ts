import 'server-only';
import { findNearestColor, type RGB } from '@/lib/generate/colorUtils';
import { medianCutQuantize } from '@/lib/generate/pixelArtProcessor';
import type { DecodedImage } from '@/lib/sprites/decodePng';
import type { PixelArt } from './asepriteDraw';

/** Less opaque than this counts as a hole. Pixel art has no half-transparent edges. */
const OPAQUE = 128;

/**
 * Turn a reference picture into pixel data that `drawPixelArt` draws (#10274): make it small, and
 * bring it down to at most `maxColors` colours. The same picture always gives the same result.
 *
 * The picture keeps its proportions and stands in the middle; what it does not fill is
 * transparent. Returns `null` for a picture in which nothing is visible.
 */
export function pixelArtFromImage(
  image: DecodedImage,
  { width, height, maxColors }: { width: number; height: number; maxColors: number },
): PixelArt | null {
  const scale = Math.max(image.width / width, image.height / height);
  const left = (width - image.width / scale) / 2;
  const top = (height - image.height / scale) / 2;
  const colors: (RGB | null)[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      // The colour in the middle of what the pixel covers, unmixed, so that edges stay sharp.
      const fromX = Math.floor((x + 0.5 - left) * scale);
      const fromY = Math.floor((y + 0.5 - top) * scale);
      const inside = fromX >= 0 && fromY >= 0 && fromX < image.width && fromY < image.height;
      const [r, g, b, opacity] = inside ? image.pixel(fromX, fromY) : [0, 0, 0, 0];
      colors.push(opacity >= OPAQUE ? [r, g, b] : null);
    }
  }

  const palette = medianCutQuantize(colors.filter((color) => color !== null), maxColors);
  if (palette.length === 0) return null;
  const hex = (color: RGB) => color.map((channel) => channel.toString(16).padStart(2, '0')).join('');
  // Two groups of similar colours can have the same average.
  const names = [...new Set(palette.map(hex))];
  return {
    width,
    height,
    palette: names,
    frames: [colors.map((color) => (color ? names.indexOf(hex(findNearestColor(color, palette))) + 1 : 0))],
    frameDurationMs: 100,
  };
}
