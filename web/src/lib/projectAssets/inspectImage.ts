/**
 * Reads the size of an image without decoding it (#10565, #10597).
 *
 * The engine decodes an image whole, and a PNG of 32 KB can need 1 GB. The rules are those
 * of `engine/src/core/image_inspect.rs`. The engine reads the header with its own decoder
 * and checks again.
 */

import { PROJECT_ASSET_LIMITS } from '@/lib/config/projectAssets';
import { sniffImageMimeType } from '@/lib/engine/textureFormatGuard';
import { refuse } from './refused';

/** A colour profile in a PNG is decompressed whole, to about 1,000 times its size. */
export const MAX_COLOUR_PROFILE = 2 ** 18;
/** Deflate makes data at most this much smaller. */
const MOST_COMPRESSION = 1032;

/** `weight` is 2 for 16 bits per colour, which take twice the memory. */
interface Size { width: number; height: number; weight: number }

/**
 * @param type What the image is said to be: `image/png` or `image/jpeg`.
 * @returns Its pixels, with 16-bit ones counted twice.
 * @throws {AssetRefusedError} When the image may not be stored.
 */
export function inspectImage(bytes: Uint8Array, type: string): number {
  if (type === 'image/png' && profileSize(bytes) > MAX_COLOUR_PROFILE) {
    refuse('colour_profile', 'an image holds a very large colour profile. Save it without one');
  }
  const size = sniffImageMimeType(bytes) !== type ? null : type === 'image/png' ? pngSize(bytes) : jpegSize(bytes);
  if (!size || size.width === 0 || size.height === 0) {
    return refuse('image_damaged', 'an image is damaged, or is not what its type says. Save it again as PNG or JPEG');
  }
  const { width, height, weight } = size;
  const side = PROJECT_ASSET_LIMITS.imageSide;
  if (Math.max(width, height) > side) {
    refuse('image_side', `an image is ${width} x ${height} pixels. The most is ${side} on each side. Make it smaller`);
  }
  return width * height * weight;
}

/** What the engine has to read and unpack before the pixels, each time it opens the image. */
export const bytesToRead = (bytes: Uint8Array): number => bytes.length + profileSize(bytes) * MOST_COMPRESSION;

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** Each chunk of a PNG is its length, its type, its data and a checksum. */
const chunkType = (bytes: Uint8Array, at: number) => Buffer.from(bytes.subarray(at + 4, at + 8)).toString('latin1');

/** The compressed size of the largest colour profile before the pixels of a PNG. */
function profileSize(bytes: Uint8Array): number {
  if (sniffImageMimeType(bytes) !== 'image/png') return 0;
  const view = viewOf(bytes);
  let largest = 0;
  for (let at = 8; at + 8 <= bytes.length && chunkType(bytes, at) !== 'IDAT'; at += 12 + view.getUint32(at)) {
    if (chunkType(bytes, at) === 'iCCP') largest = Math.max(largest, view.getUint32(at));
  }
  return largest;
}

function pngSize(bytes: Uint8Array): Size | null {
  const view = viewOf(bytes);
  if (bytes.length < 33 || view.getUint32(8) !== 13 || chunkType(bytes, 8) !== 'IHDR') return null;
  return { width: view.getUint32(16), height: view.getUint32(20), weight: bytes[24] === 16 ? 2 : 1 };
}

function jpegSize(bytes: Uint8Array): Size | null {
  const view = viewOf(bytes);
  let at = 2;
  while (at + 9 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1];
    // Any number of 0xff bytes may fill the space before a marker.
    if (marker === 0xff) { at += 1; continue; }
    // SOF0 to SOF15 hold the size; C4, C8 and CC in that range are other things.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: view.getUint16(at + 5), width: view.getUint16(at + 7), weight: 1 };
    }
    at += 2 + view.getUint16(at + 2);
  }
  return null;
}
