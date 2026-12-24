/**
 * Reads the size of an image without decoding it (#10565, #10597).
 *
 * The engine decodes an image whole, and a PNG of 32 KB can need 1 GB. The rules are those
 * of `engine/src/core/image_inspect.rs`. The engine reads the header with its own decoder
 * and checks again.
 */

import { inflateSync } from 'node:zlib';
import { PROJECT_ASSET_LIMITS } from '@/lib/config/projectAssets';
import { sniffImageMimeType } from '@/lib/engine/textureFormatGuard';
import { refuse } from './refused';

/** Named as in the engine. A test compares them. */
export const IMAGE_LIMITS = {
  /** A colour profile in a PNG is decompressed whole, to about 1,000 times its size. */
  MAX_COLOUR_PROFILE: 2 ** 18,
  /** The same after it is unpacked. */
  MAX_UNPACKED_PROFILE: 2 ** 24,
  /** What opening images may take, as the time to read this many bytes. */
  MAX_IMAGE_BYTES: 2 ** 30,
  /** Pixels that the scans of JPEG images go over, once for each colour in a scan. */
  MAX_SCANNED: 2 ** 31,
} as const;
const { MAX_COLOUR_PROFILE, MAX_UNPACKED_PROFILE, MAX_IMAGE_BYTES, MAX_SCANNED } = IMAGE_LIMITS;

// What takes the engine's decoders longer than its size, as the time to read this many bytes.
// `image_inspect.rs` says why, and has the same numbers.
const [MARKER_COST, XMP_STEP, TABLE_COST] = [128, 12, 3072];
const [CHUNK_COST, PIXEL_CHUNK_COST, PIXEL_BYTE_COST, DEFLATE_COST] = [1024, 128, 16, 256];

/** `weight` is 2 for 16 bits per colour, which take twice the memory. */
interface Size { width: number; height: number; weight: number }

/** What decoding an image takes. 16-bit pixels count twice. */
export interface ImageCost { pixels: number; scanned: number }

const tooSlow = (): never => refuse(
  'image_parts', 'an image takes too long to read. Save it again as PNG or JPEG, without extra data',
);

/**
 * @param type What the image is said to be: `image/png` or `image/jpeg`.
 * @throws {AssetRefusedError} When the image may not be stored.
 */
export function inspectImage(bytes: Uint8Array, type: string): ImageCost {
  const { opening, scannedColours } = workOf(bytes);
  if (opening > MAX_IMAGE_BYTES) tooSlow();
  const size = sniffImageMimeType(bytes) !== type ? null : type === 'image/png' ? pngSize(bytes) : jpegSize(bytes);
  if (!size || size.width === 0 || size.height === 0) {
    return refuse('image_damaged', 'an image is damaged, or is not what its type says. Save it again as PNG or JPEG');
  }
  const { width, height, weight } = size;
  const side = PROJECT_ASSET_LIMITS.imageSide;
  if (Math.max(width, height) > side) {
    refuse('image_side', `an image is ${width} x ${height} pixels. The most is ${side} on each side. Make it smaller`);
  }
  const scanned = width * height * scannedColours;
  if (scanned > MAX_SCANNED) tooSlow();
  return { pixels: width * height * weight, scanned };
}

/**
 * What opening the image takes the engine, compared with `MAX_IMAGE_BYTES`. This reads the
 * whole image: check how many bytes that is before.
 */
export const openingCost = (bytes: Uint8Array): number => workOf(bytes).opening;

/** `scannedColours` are those of all scans of a JPEG. Each goes over all pixels. */
interface Work { opening: number; scannedColours: number }

function workOf(bytes: Uint8Array): Work {
  const type = sniffImageMimeType(bytes);
  const { opening, scannedColours } = type === 'image/png' ? { opening: pngWork(bytes), scannedColours: 0 }
    : type === 'image/jpeg' ? jpegWork(bytes) : { opening: 0, scannedColours: 0 };
  return { opening: opening + bytes.length, scannedColours };
}

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** The type of a chunk as a number, because a text for each of millions takes long. */
const chunkType = (name: string) => Buffer.from(name, 'latin1').readUInt32BE();
const [IHDR, ICCP, IDAT] = ['IHDR', 'iCCP', 'IDAT'].map(chunkType);

/** Each chunk is its length, its type, its data and a checksum. */
function pngWork(bytes: Uint8Array): number {
  const view = viewOf(bytes);
  let [cost, beforePixels, hasProfile] = [0, true, false];
  for (let at = 8; at + 8 <= bytes.length;) {
    const [length, type] = [view.getUint32(at), view.getUint32(at + 4)];
    if (type === IDAT) {
      beforePixels = false;
      cost += PIXEL_CHUNK_COST + PIXEL_BYTE_COST * Math.min(length, bytes.length - at - 8);
    } else {
      cost += CHUNK_COST;
      // The decoder looks at the first, and at none after the pixels.
      if (type === ICCP && beforePixels && !hasProfile) {
        hasProfile = true;
        cost += profileCost(length, bytes.subarray(at + 8, at + 8 + length));
      }
    }
    at += 12 + length;
  }
  return cost;
}

/** @param data Can be shorter than the chunk says. */
function profileCost(length: number, data: Uint8Array): number {
  const tooLarge = () => refuse('colour_profile', 'an image holds a very large colour profile. Save it without one');
  if (length > MAX_COLOUR_PROFILE) tooLarge();
  // A name, a zero, the kind of compression, and the profile.
  const end = data.indexOf(0);
  let unpacked: number = MAX_UNPACKED_PROFILE;
  try {
    unpacked = inflateSync(end < 0 ? data.subarray(0, 0) : data.subarray(end + 2), { maxOutputLength: MAX_UNPACKED_PROFILE }).length;
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ERR_BUFFER_TOO_LARGE') tooLarge();
    // The engine goes on without it, after it has unpacked as much as this.
  }
  return DEFLATE_COST * length + unpacked;
}

/** `http://ns.adobe.com/xmp/extension/` and a zero. */
const EXTENDED_XMP = Buffer.from('http://ns.adobe.com/xmp/extension/\0', 'latin1');

/**
 * The decoder looks for the next marker wherever the last segment ended, and skips what is
 * not one. So this does not follow the segments: each marker is 0xff and a byte that is not
 * 0x00 or 0xff, and none can be missed.
 */
function jpegWork(bytes: Uint8Array): Work {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let [markers, xmp, tables, scannedColours] = [0, 0, 0, 0];
  for (let at = nextMarker(file, 0); at >= 0; at = nextMarker(file, at + 1)) {
    const marker = file[at + 1];
    markers += 1;
    if (marker === 0xc4 && at + 4 <= file.length) tables += Math.floor(file.readUInt16BE(at + 2) / 17);
    else if (marker === 0xe1 && file.subarray(at + 4, at + 4 + EXTENDED_XMP.length).equals(EXTENDED_XMP)) xmp += 1;
    // Any other number of colours is an error.
    else if (marker === 0xda && file[at + 4] >= 1 && file[at + 4] <= 4) scannedColours += file[at + 4];
  }
  return { opening: xmp * markers * XMP_STEP + markers * MARKER_COST + tables * TABLE_COST, scannedColours };
}

function pngSize(bytes: Uint8Array): Size | null {
  const view = viewOf(bytes);
  if (bytes.length < 33 || view.getUint32(8) !== 13 || view.getUint32(12) !== IHDR) return null;
  return { width: view.getUint32(16), height: view.getUint32(20), weight: bytes[24] === 16 ? 2 : 1 };
}

function jpegSize(bytes: Uint8Array): Size | null {
  const view = viewOf(bytes);
  for (let at = nextMarker(bytes, 2); at >= 0 && at + 9 <= bytes.length;) {
    const marker = bytes[at + 1];
    // SOF0 to SOF15 hold the size; C4, C8 and CC in that range are other things.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: view.getUint16(at + 5), width: view.getUint16(at + 7), weight: 1 };
    }
    // Some files have bytes between the segments, which the decoder skips.
    at = nextMarker(bytes, at + 2 + view.getUint16(at + 2));
  }
  return null;
}

/** A marker is 0xff and a byte that is not 0x00 or 0xff. @returns Where the next one is, or -1. */
function nextMarker(bytes: Uint8Array, from: number): number {
  for (let at = bytes.indexOf(0xff, from); at >= 0; at = bytes.indexOf(0xff, at + 1)) {
    if (at + 1 < bytes.length && bytes[at + 1] !== 0 && bytes[at + 1] !== 0xff) return at;
  }
  return -1;
}
