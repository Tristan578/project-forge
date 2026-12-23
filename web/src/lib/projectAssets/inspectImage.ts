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
/** Opening an image takes as long for each part of it as for this many bytes in one part. */
const PART_COST = 128;

/** `weight` is 2 for 16 bits per colour, which take twice the memory. */
interface Size { width: number; height: number; weight: number }

/**
 * @param type What the image is said to be: `image/png` or `image/jpeg`.
 * @returns Its pixels, with 16-bit ones counted twice.
 * @throws {AssetRefusedError} When the image may not be stored.
 */
export function inspectImage(bytes: Uint8Array, type: string): number {
  if (type === 'image/png' && partsOf(bytes).profile > MAX_COLOUR_PROFILE) {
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

/**
 * What the engine has to read and unpack each time it opens the image, in bytes. This reads
 * the whole image: check how many bytes that is before.
 */
export function bytesToRead(bytes: Uint8Array): number {
  const { count, profile } = partsOf(bytes);
  return bytes.length + profile * MOST_COMPRESSION + count * PART_COST;
}

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** The type of a chunk as a number, because a text for each of millions takes long. */
const chunkType = (name: string) => Buffer.from(name, 'latin1').readUInt32BE();
const [IHDR, ICCP, IDAT] = ['IHDR', 'iCCP', 'IDAT'].map(chunkType);

/**
 * The chunks of a PNG or the segments of a JPEG. They can be empty, so that a file has
 * millions. `profile` is the compressed size of the largest colour profile before the
 * pixels of a PNG.
 */
interface Parts { count: number; profile: number }

function partsOf(bytes: Uint8Array): Parts {
  const type = sniffImageMimeType(bytes);
  return type === 'image/png' ? pngParts(bytes) : type === 'image/jpeg' ? jpegParts(bytes) : { count: 0, profile: 0 };
}

/** Each chunk is its length, its type, its data and a checksum. */
function pngParts(bytes: Uint8Array): Parts {
  const view = viewOf(bytes);
  let [count, profile, beforePixels] = [0, 0, true];
  for (let at = 8; at + 8 <= bytes.length;) {
    const [length, type] = [view.getUint32(at), view.getUint32(at + 4)];
    count += 1;
    if (type === IDAT) beforePixels = false;
    else if (type === ICCP && beforePixels) profile = Math.max(profile, length);
    at += 12 + length;
  }
  return { count, profile };
}

function jpegParts(bytes: Uint8Array): Parts {
  const view = viewOf(bytes);
  let count = 0;
  for (let at = 2; at + 2 <= bytes.length && bytes[at] === 0xff;) {
    const marker = bytes[at + 1];
    if (marker === 0xda) break; // The pixels.
    if (marker === 0xff) at += 1;
    else if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) at += 2; // These have no length.
    else if (at + 4 <= bytes.length) at += 2 + Math.max(2, view.getUint16(at + 2));
    else break;
    count += 1;
  }
  return { count, profile: 0 };
}

function pngSize(bytes: Uint8Array): Size | null {
  const view = viewOf(bytes);
  if (bytes.length < 33 || view.getUint32(8) !== 13 || view.getUint32(12) !== IHDR) return null;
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
