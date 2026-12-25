/**
 * Reads the start of an image before a browser decodes it. A file of a few kilobytes can
 * claim to be 30,000 by 30,000 pixels, and decoding it would take the page down.
 */
import { MAX_ALL_IMAGE_BYTES, MAX_ALL_IMAGE_PIXELS, MAX_IMAGE_BYTES, MAX_IMAGE_SIDE, MAX_IMAGES } from './limits';

interface Size { width: number; height: number }

const text = (bytes: Uint8Array, start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length));
const big = (bytes: Uint8Array, at: number, length: number) => {
  let value = 0;
  for (let i = 0; i < length; i += 1) value = value * 256 + (bytes[at + i] ?? NaN);
  return value;
};
const little = (bytes: Uint8Array, at: number, length: number) => {
  let value = 0;
  for (let i = length - 1; i >= 0; i -= 1) value = value * 256 + (bytes[at + i] ?? NaN);
  return value;
};

function readPng(bytes: Uint8Array): Size | null {
  if (text(bytes, 0, 8) !== '\x89PNG\r\n\x1a\n' || text(bytes, 12, 4) !== 'IHDR') return null;
  for (let at = 8; at + 8 <= bytes.length; at += 12 + big(bytes, at, 4)) {
    const name = text(bytes, at + 4, 4);
    // Animated. The list of frames has to come before the picture.
    if (name === 'acTL') return null;
    if (name === 'IDAT') break;
  }
  return { width: big(bytes, 16, 4), height: big(bytes, 20, 4) };
}

function readJpeg(bytes: Uint8Array): Size | null {
  if (big(bytes, 0, 2) !== 0xffd8) return null;
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    // These have no length, and none belongs before the picture. A reader that takes the bytes
    // after them for one lands in a comment, where a file can claim any size.
    if (marker <= 0x01 || (marker >= 0xd0 && marker <= 0xda)) return null;
    if (marker === 0xff) at += 1;
    // A start of frame, which are these but for three that are something else.
    else if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: big(bytes, at + 7, 2), height: big(bytes, at + 5, 2) };
    } else {
      const length = big(bytes, at + 2, 2);
      if (length < 2) return null;
      at += 2 + length;
    }
  }
  return null;
}

function readWebp(bytes: Uint8Array): Size | null {
  if (text(bytes, 0, 4) !== 'RIFF' || text(bytes, 8, 4) !== 'WEBP') return null;
  let size: Size | null = null;
  const join = (next: Size) => {
    // What the file says of itself and what its picture says can differ. The larger counts.
    size = { width: Math.max(size?.width ?? 0, next.width), height: Math.max(size?.height ?? 0, next.height) };
  };
  for (let at = 12; at + 8 <= bytes.length;) {
    const name = text(bytes, at, 4);
    const length = little(bytes, at + 4, 4);
    if (name === 'ANIM' || name === 'ANMF') return null;
    if (name === 'VP8X') {
      if ((bytes[at + 8] & 2) !== 0) return null;
      join({ width: little(bytes, at + 12, 3) + 1, height: little(bytes, at + 15, 3) + 1 });
    }
    if (name === 'VP8 ') join({ width: little(bytes, at + 14, 2) & 0x3fff, height: little(bytes, at + 16, 2) & 0x3fff });
    if (name === 'VP8L') {
      const bits = little(bytes, at + 9, 4);
      join({ width: (bits % 0x4000) + 1, height: (Math.floor(bits / 0x4000) % 0x4000) + 1 });
    }
    at += 8 + length + (length % 2);
  }
  return size;
}

function readGif(bytes: Uint8Array): Size | null {
  if (!['GIF87a', 'GIF89a'].includes(text(bytes, 0, 6))) return null;
  const table = (flags: number) => ((flags & 0x80) !== 0 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  let size: Size = { width: little(bytes, 6, 2), height: little(bytes, 8, 2) };
  let frames = 0;
  let at = 13 + table(bytes[10]);
  const skipBlocks = () => {
    while (at < bytes.length && bytes[at] !== 0) at += bytes[at] + 1;
    at += 1;
  };
  while (at < bytes.length && bytes[at] !== 0x3b) {
    if (bytes[at] === 0x21) {
      at += 2;
      skipBlocks();
    } else if (bytes[at] === 0x2c) {
      frames += 1;
      if (frames > 1) return null;
      // A frame can be larger than the picture says, and is decoded all the same.
      size = {
        width: Math.max(size.width, little(bytes, at + 1, 2) + little(bytes, at + 5, 2)),
        height: Math.max(size.height, little(bytes, at + 3, 2) + little(bytes, at + 7, 2)),
      };
      at += 10 + table(bytes[at + 9]) + 1;
      skipBlocks();
    } else return null;
  }
  return frames === 1 ? size : null;
}

const READERS: Record<string, (bytes: Uint8Array) => Size | null> = { png: readPng, jpeg: readJpeg, webp: readWebp, gif: readGif };

/** The size of a still image, or `null` when it is none, or not what its address says. */
export function readImageSize(type: string, bytes: Uint8Array): Size | null {
  const size = Object.hasOwn(READERS, type) ? READERS[type](bytes) : null;
  return size && size.width > 0 && size.height > 0 ? size : null;
}

const ADDRESS = /^data:image\/(png|jpeg|jpg|webp|gif);base64,/;

/** Decides about the images of one game. They share their limits. */
export function createImageCheck(): (src: string) => boolean {
  const known = new Map<string, boolean>();
  let count = 0;
  let allBytes = 0;
  let allPixels = 0;
  const check = (src: string): boolean => {
    const match = ADDRESS.exec(src.slice(0, 40));
    const data = match ? src.slice(match[0].length) : '';
    // Three bytes in four characters.
    if (!match || count >= MAX_IMAGES || data.length * 0.75 > MAX_IMAGE_BYTES + 3) return false;
    let bytes: Uint8Array;
    try {
      const decoded = atob(data);
      bytes = new Uint8Array(decoded.length);
      for (let i = 0; i < decoded.length; i += 1) bytes[i] = decoded.charCodeAt(i);
    } catch {
      return false;
    }
    const size = readImageSize(match[1] === 'jpg' ? 'jpeg' : match[1], bytes);
    if (!size || size.width > MAX_IMAGE_SIDE || size.height > MAX_IMAGE_SIDE) return false;
    const pixels = size.width * size.height;
    if (allBytes + bytes.length > MAX_ALL_IMAGE_BYTES || allPixels + pixels > MAX_ALL_IMAGE_PIXELS) return false;
    count += 1;
    allBytes += bytes.length;
    allPixels += pixels;
    return true;
  };
  return (src) => {
    let allowed = known.get(src);
    if (allowed === undefined) known.set(src, allowed = check(src));
    return allowed;
  };
}
