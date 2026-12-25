import { Kept, startsWith, viewOf } from './parts';

/** Start of scan, after which the pixels follow without a length. */
const SOS = 0xda;
const EOI = 0xd9;
/** Markers that stand alone: TEM, RST0 to RST7 and SOI. */
const isAlone = (marker: number) => marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8);

/** Whether a segment is needed to decode the picture. */
function isNeeded(bytes: Uint8Array, marker: number, data: number): boolean {
  if (marker === 0xfe) return false;
  if (marker < 0xe0 || marker > 0xef) return true;
  // Of the application segments, only these change the picture: the colour profile, and
  // how Adobe stores colours. EXIF, XMP, IPTC and everything else go.
  return (marker === 0xe2 && startsWith(bytes, 'ICC_PROFILE\0', data)) || (marker === 0xee && startsWith(bytes, 'Adobe', data));
}

/**
 * The turn that EXIF names goes too. The engine never looked at it, so the picture in the
 * game stays as it is; `uprightPhoto` turns a photo when it is picked.
 */
export function cleanJpeg(bytes: Uint8Array): Uint8Array {
  const view = viewOf(bytes);
  const kept = new Kept(bytes);
  kept.add(0, 2);
  for (let at = 2; at < bytes.length;) {
    const marker = bytes[at] === 0xff ? bytes[at + 1] : undefined;
    if (marker === EOI) {
      // Phones put a film, more pictures or a depth map after the end.
      kept.add(at, at + 2);
      return kept.result();
    }
    if (marker === undefined || marker === 0x00 || marker === 0xff || isAlone(marker)) {
      // Pixels, or fill bytes. Up to where the next segment can begin.
      let end = at + 1;
      while (end < bytes.length && !(bytes[end] === 0xff && bytes[end + 1] > 0x01 && bytes[end + 1] !== 0xff && !isAlone(bytes[end + 1]))) end += 1;
      kept.add(at, end);
      at = end;
      continue;
    }
    const length = at + 4 <= bytes.length ? view.getUint16(at + 2) : 0;
    const end = Math.min(at + 2 + Math.max(length, 2), bytes.length);
    if (marker === 0xe0 && startsWith(bytes, 'JFIF\0', at + 4) && length >= 16 && end >= at + 18) {
      // Without the small preview that can follow. The picture may have been cut since.
      kept.add(at, at + 18);
      kept.view().setUint16(kept.length - 16, 16);
      kept.view().setUint16(kept.length - 2, 0);
    } else if (isNeeded(bytes, marker, at + 4)) kept.add(at, end);
    at = end;
    if (marker === SOS) {
      // The pixels of this scan. A 0xff in them is followed by 0 or a restart marker.
      while (at < bytes.length && !(bytes[at] === 0xff && bytes[at + 1] !== 0x00 && !(bytes[at + 1] >= 0xd0 && bytes[at + 1] <= 0xd7))) at += 1;
      kept.add(end, at);
    }
  }
  return kept.result();
}

/** Chunks that change how the picture looks. Those whose name begins with a capital always do. */
const PNG_LOOKS = new Set(['tRNS', 'cHRM', 'gAMA', 'iCCP', 'sBIT', 'sRGB', 'cICP', 'mDCV', 'cLLI', 'bKGD', 'pHYs', 'hIST'].map(chunkCode));
const IEND = chunkCode('IEND');

function chunkCode(name: string): number {
  return [...name].reduce((code, letter) => code * 256 + letter.charCodeAt(0), 0);
}

export function cleanPng(bytes: Uint8Array): Uint8Array {
  const view = viewOf(bytes);
  const kept = new Kept(bytes);
  kept.add(0, 8);
  for (let at = 8; at + 8 <= bytes.length;) {
    const end = Math.min(at + 12 + view.getUint32(at), bytes.length);
    const type = view.getUint32(at + 4);
    if ((bytes[at + 4] & 0x20) === 0 || PNG_LOOKS.has(type)) kept.add(at, end);
    at = end;
    // What follows the end is no part of the picture.
    if (type === IEND) return kept.result();
  }
  return kept.result();
}
