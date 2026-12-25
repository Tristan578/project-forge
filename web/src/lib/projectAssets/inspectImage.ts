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
import { deflateCost } from './deflateWork';
import { jpegSize } from './jpegSize';
import { refuse } from './refused';

/** Named as in the engine. A test compares them. */
export const IMAGE_LIMITS = {
  /** A colour profile in a PNG is decompressed whole, to about 1,000 times its size. */
  MAX_COLOUR_PROFILE: 2 ** 18,
  /** The same after it is unpacked. */
  MAX_UNPACKED_PROFILE: 2 ** 24,
  /** What opening images may take, as the time to read this many bytes. */
  MAX_IMAGE_BYTES: 2 ** 30,
  /** What the scans of JPEG images may take, as pixels that are gone over, once for each colour in a scan. */
  MAX_SCANNED: 2 ** 31,
  /** What all images of a model may take together, in tenths of a nanosecond: 15 seconds. */
  MAX_DECODING: 150_000_000_000,
} as const;
const { MAX_COLOUR_PROFILE, MAX_UNPACKED_PROFILE, MAX_IMAGE_BYTES, MAX_SCANNED } = IMAGE_LIMITS;

/**
 * What takes the engine's decoders longer than its size, as the time to read this many bytes.
 * `image_inspect.rs` says why. Named as there; a test compares them.
 */
export const IMAGE_COSTS = {
  MARKER_COST: 128, XMP_STEP: 12, TABLE_COST: 3072, CHUNK_COST: 1024, PIXEL_CHUNK_COST: 128,
  // In the unit of `MAX_SCANNED`.
  JPEG_BYTE_COST: 40, PROGRESSIVE_BYTE_COST: 16,
  /** The largest block of pixels that a scan goes over whole. */
  SCAN_BLOCK: 32,
  // The parts of `MAX_DECODING`: each unit of the two limits before it, and each pixel.
  OPENING_TIME: 20, SCAN_TIME: 32, PNG_PIXEL_TIME: 840, JPEG_PIXEL_TIME: 385,
} as const;
const {
  MARKER_COST, XMP_STEP, TABLE_COST, CHUNK_COST, PIXEL_CHUNK_COST, JPEG_BYTE_COST, PROGRESSIVE_BYTE_COST, SCAN_BLOCK,
  OPENING_TIME, SCAN_TIME, PNG_PIXEL_TIME, JPEG_PIXEL_TIME,
} = IMAGE_COSTS;

/** `weight` is 2 for 16 bits per colour, which take twice the memory. */
interface Size { width: number; height: number; weight: number }

/** What decoding an image takes. 16-bit pixels count twice. */
export interface ImageCost {
  pixels: number;
  scanned: number;
  /** See `MAX_DECODING`. */
  time: number;
}

const tooSlow = (): never => refuse(
  'image_parts', 'an image takes too long to read. Make it smaller, or save it again as PNG or JPEG without extra data',
);

/**
 * @param type What the image is said to be: `image/png` or `image/jpeg`.
 * @throws {AssetRefusedError} When the image may not be stored.
 */
export function inspectImage(bytes: Uint8Array, type: string): ImageCost {
  const work = workOf(bytes);
  if (work.opening > MAX_IMAGE_BYTES) tooSlow();
  return sizeOf(bytes, type, work);
}

/** The same, with a `work` that is known not to be too much. */
export function sizeOf(bytes: Uint8Array, type: string, work: ImageWork): ImageCost {
  const size = sniffImageMimeType(bytes) !== type ? null : type === 'image/png' ? pngSize(bytes) : jpegSizeOf(bytes);
  if (!size || size.width === 0 || size.height === 0) {
    return refuse('image_damaged', 'an image is damaged, or is not what its type says. Save it again as PNG or JPEG');
  }
  const { width, height, weight } = size;
  const side = PROJECT_ASSET_LIMITS.imageSide;
  if (Math.max(width, height) > side) {
    refuse('image_side', `an image is ${width} x ${height} pixels. The most is ${side} on each side. Make it smaller`);
  }
  const [blocksWide, blocksHigh] = [width, height].map((pixels) => Math.ceil(pixels / SCAN_BLOCK) * SCAN_BLOCK);
  const scanned = blocksWide * blocksHigh * work.scannedColours + work.scannedBytes;
  if (scanned > MAX_SCANNED) tooSlow();
  const pixels = width * height * weight;
  const pixelTime = type === 'image/png' ? PNG_PIXEL_TIME : JPEG_PIXEL_TIME;
  return { pixels, scanned, time: pixels * pixelTime + scanned * SCAN_TIME + work.opening * OPENING_TIME };
}

/** What can be known of the engine's work from the bytes alone. */
export interface ImageWork {
  /** Compared with `MAX_IMAGE_BYTES`. */
  opening: number;
  /** The colours of all scans of a JPEG. Each goes over all pixels, and whole blocks. */
  scannedColours: number;
  /** What the bytes of a JPEG take in the scans. */
  scannedBytes: number;
}

/** This reads the whole image: check how many bytes that is before. */
export function workOf(bytes: Uint8Array): ImageWork {
  const type = sniffImageMimeType(bytes);
  const work = type === 'image/jpeg' ? jpegWork(bytes)
    : { opening: type === 'image/png' ? pngWork(bytes) : 0, scannedColours: 0, scannedBytes: 0 };
  return { ...work, opening: work.opening + bytes.length };
}

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** The type of a chunk as a number, because a text for each of millions takes long. */
const chunkType = (name: string) => Buffer.from(name, 'latin1').readUInt32BE();
const [IHDR, ICCP, IDAT] = ['IHDR', 'iCCP', 'IDAT'].map(chunkType);

/** Each chunk is its length, its type, its data and a checksum. */
function pngWork(bytes: Uint8Array): number {
  const view = viewOf(bytes);
  let [cost, beforePixels, hasProfile] = [0, true, false];
  // One buffer, as large as they can be together. A file of 50 MB can hold millions of them,
  // and a view of each took ten times its size.
  let [pixels, pixelBytes] = [new Uint8Array(0), 0];
  for (let at = 8; at + 8 <= bytes.length;) {
    const [length, type] = [view.getUint32(at), view.getUint32(at + 4)];
    if (type === IDAT) {
      beforePixels = false;
      cost += PIXEL_CHUNK_COST;
      if (pixels.length === 0) pixels = new Uint8Array(bytes.length - at);
      const data = bytes.subarray(at + 8, at + 8 + length);
      pixels.set(data, pixelBytes);
      pixelBytes += data.length;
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
  // The decoder reads what they hold together as one.
  return cost + deflateCost(pixels.subarray(0, pixelBytes), MAX_IMAGE_BYTES);
}

/** @param data Can be shorter than the chunk says. */
function profileCost(length: number, data: Uint8Array): number {
  const tooLarge = () => refuse('colour_profile', 'an image holds a very large colour profile. Save it without one');
  if (length > MAX_COLOUR_PROFILE) tooLarge();
  // A name, a zero, the kind of compression, and the profile.
  const end = data.indexOf(0);
  const compressed = end < 0 ? data.subarray(0, 0) : data.subarray(end + 2);
  let unpacked: number = MAX_UNPACKED_PROFILE;
  try {
    unpacked = inflateSync(compressed, { maxOutputLength: MAX_UNPACKED_PROFILE }).length;
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ERR_BUFFER_TOO_LARGE') tooLarge();
    // The engine goes on without it, after it has unpacked as much as this.
  }
  return deflateCost(compressed, MAX_IMAGE_BYTES) + unpacked;
}

/** `http://ns.adobe.com/xmp/extension/` and a zero. */
const EXTENDED_XMP = Buffer.from('http://ns.adobe.com/xmp/extension/\0', 'latin1');

/**
 * The decoder looks for the next marker wherever the last segment ended, and skips what is
 * not one. So this does not follow the segments: each marker is 0xff and a byte that is not
 * 0x00 or 0xff, and none can be missed.
 */
function jpegWork(bytes: Uint8Array): ImageWork {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let [markers, xmp, tables, scannedColours] = [0, 0, 0, 0];
  let byteCost: number = PROGRESSIVE_BYTE_COST;
  for (let at = nextMarker(file, 0); at >= 0; at = nextMarker(file, at + 1)) {
    const marker = file[at + 1];
    markers += 1;
    if (marker === 0xc4 && at + 4 <= file.length) tables += Math.floor(file.readUInt16BE(at + 2) / 17);
    else if (marker === 0xe1 && file.subarray(at + 4, at + 4 + EXTENDED_XMP.length).equals(EXTENDED_XMP)) xmp += 1;
    // It can also be in a small preview inside a progressive one: that does no harm.
    else if (marker === 0xc0 || marker === 0xc1) byteCost = JPEG_BYTE_COST;
    // Any other number of colours is an error.
    else if (marker === 0xda && file[at + 4] >= 1 && file[at + 4] <= 4) scannedColours += file[at + 4];
  }
  return {
    opening: xmp * markers * XMP_STEP + markers * MARKER_COST + tables * TABLE_COST,
    scannedColours,
    scannedBytes: byteCost * bytes.length,
  };
}

function pngSize(bytes: Uint8Array): Size | null {
  const view = viewOf(bytes);
  if (bytes.length < 33 || view.getUint32(8) !== 13 || view.getUint32(12) !== IHDR) return null;
  return { width: view.getUint32(16), height: view.getUint32(20), weight: bytes[24] === 16 ? 2 : 1 };
}

function jpegSizeOf(bytes: Uint8Array): Size | null {
  const size = jpegSize(bytes);
  return size && { ...size, weight: 1 };
}

/** A marker is 0xff and a byte that is not 0x00 or 0xff. @returns Where the next one is, or -1. */
function nextMarker(bytes: Uint8Array, from: number): number {
  // Not `indexOf`, which is slow when nearly every byte is 0xff.
  for (let at = from; at + 1 < bytes.length; at += 1) {
    if (bytes[at] === 0xff && bytes[at + 1] !== 0 && bytes[at + 1] !== 0xff) return at;
  }
  return -1;
}
