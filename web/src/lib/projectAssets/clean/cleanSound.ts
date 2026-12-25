import { Kept, startsWith, viewOf } from './parts';

/** Titles and pictures stand before the sound (ID3v2) and after it (ID3v1, APE). */
export function cleanMp3(bytes: Uint8Array): Uint8Array {
  let [start, end] = [0, bytes.length];
  while (startsWith(bytes, 'ID3', start) && start + 10 <= end) {
    // The size has 7 bits in each byte. A flag says that 10 more bytes follow.
    const size = [6, 7, 8, 9].reduce((sum, at) => sum * 128 + (bytes[start + at] & 0x7f), 0);
    start += 10 + size + ((bytes[start + 5] & 0x10) !== 0 ? 10 : 0);
  }
  for (let before = -1; before !== end;) {
    before = end;
    if (end - 128 >= start && startsWith(bytes, 'TAG', end - 128)) end -= 128;
    if (end - 32 >= start && startsWith(bytes, 'APETAGEX', end - 32)) {
      const view = viewOf(bytes);
      const size = view.getUint32(end - 20, true) + ((view.getUint32(end - 12, true) & 0x8000_0000) !== 0 ? 32 : 0);
      if (size >= 32 && end - size >= start) end -= size;
    }
  }
  // A file that is all title is refused as something that is not a sound.
  return start === 0 && end === bytes.length ? bytes : bytes.slice(Math.min(start, end), end);
}

const WAV_SOUND = ['fmt ', 'fact', 'data', 'smpl', 'cue '];

export function cleanWav(bytes: Uint8Array): Uint8Array {
  const view = viewOf(bytes);
  const kept = new Kept(bytes);
  kept.add(0, 12);
  for (let at = 12; at + 8 <= bytes.length;) {
    // A chunk has an even length. The last one is sometimes cut short.
    const length = view.getUint32(at + 4, true);
    const end = Math.min(at + 8 + length + (length % 2), bytes.length);
    if (WAV_SOUND.some((name) => startsWith(bytes, name, at))) kept.add(at, end);
    at = end;
  }
  const clean = kept.result();
  // The size that the file says it has, only when something went.
  if (clean !== bytes) viewOf(clean).setUint32(4, clean.length - 8, true);
  return clean;
}

/** STREAMINFO, SEEKTABLE and CUESHEET. The others are titles, pictures, padding and data of programs. */
const FLAC_SOUND = [0, 3, 5];

export function cleanFlac(bytes: Uint8Array): Uint8Array {
  const kept = new Kept(bytes);
  kept.add(0, 4);
  let lastHeader = -1;
  for (let at = 4; at + 4 <= bytes.length;) {
    const end = Math.min(at + 4 + bytes[at + 1] * 65_536 + bytes[at + 2] * 256 + bytes[at + 3], bytes.length);
    const isLast = (bytes[at] & 0x80) !== 0;
    if (FLAC_SOUND.includes(bytes[at] & 0x7f)) {
      lastHeader = kept.length;
      kept.add(at, end);
    }
    at = end;
    if (!isLast) continue;
    kept.add(at, bytes.length);
    break;
  }
  const clean = kept.result();
  if (clean !== bytes && lastHeader >= 0) clean[lastHeader] |= 0x80;
  return clean;
}

/**
 * Titles are in the second packet of an Ogg stream. Its length decides where the sound
 * begins, so the texts are overwritten and not taken out.
 */
export function cleanOgg(bytes: Uint8Array): Uint8Array {
  const pages = oggPages(bytes);
  // Where each byte of the second packet of the first stream is.
  const places: { from: number; to: number }[] = [];
  let packet = 0;
  for (const page of pages) {
    if (page.stream !== pages[0].stream) continue;
    for (const { from, to, isEnd } of page.segments) {
      if (packet === 1) places.push({ from, to });
      if (isEnd) packet += 1;
      if (packet > 1) break;
    }
    if (packet > 1) break;
  }
  const comment = new Uint8Array(places.reduce((sum, { from, to }) => sum + to - from, 0));
  let filled = 0;
  for (const { from, to } of places) {
    comment.set(bytes.subarray(from, to), filled);
    filled += to - from;
  }
  if (!blankComment(comment)) return bytes;

  const clean = bytes.slice();
  filled = 0;
  for (const { from, to } of places) {
    clean.set(comment.subarray(filled, filled + to - from), from);
    filled += to - from;
  }
  for (const { start, end } of pages.filter((page) => places.some(({ from }) => from >= page.start && from < page.end))) {
    viewOf(clean).setUint32(start + 22, 0, true);
    viewOf(clean).setUint32(start + 22, oggChecksum(clean.subarray(start, end)), true);
  }
  return clean;
}

interface OggPage { start: number; end: number; stream: number; segments: { from: number; to: number; isEnd: boolean }[] }

/** The pages up to where the titles end: at most as many as hold a large picture. */
function oggPages(bytes: Uint8Array): OggPage[] {
  const view = viewOf(bytes);
  const pages: OggPage[] = [];
  let ends = 0;
  for (let start = 0; startsWith(bytes, 'OggS', start) && start + 27 <= bytes.length && ends < 2;) {
    const count = bytes[start + 26];
    const stream = view.getUint32(start + 14, true);
    const segments: OggPage['segments'] = [];
    let at = start + 27 + count;
    for (let i = 0; i < count; i += 1) {
      const length = bytes[start + 27 + i] ?? 0;
      const to = Math.min(at + length, bytes.length);
      // A packet goes on until a segment that is not full.
      segments.push({ from: Math.min(at, bytes.length), to, isEnd: length < 255 });
      at += length;
      if (length < 255 && (pages.length === 0 || stream === pages[0].stream)) ends += 1;
    }
    pages.push({ start, end: Math.min(at, bytes.length), stream, segments });
    start = at;
  }
  return pages;
}

/** Overwrite the maker and every `NAME=text`. @returns Whether anything changed. */
function blankComment(packet: Uint8Array): boolean {
  const start = startsWith(packet, '\x03vorbis') ? 7 : startsWith(packet, 'OpusTags') ? 8 : -1;
  if (start < 0) return false;
  const view = viewOf(packet);
  let changed = false;
  let at = start;
  const blank = (isComment: boolean): boolean => {
    if (at + 4 > packet.length) return false;
    const end = at + 4 + view.getUint32(at, true);
    if (end > packet.length) return false;
    for (let i = at + 4; i < end; i += 1) {
      // Some players want a name in each: `X=` and spaces.
      const empty = isComment && i < at + 6 ? 'X='.charCodeAt(i - at - 4) : 0x20;
      changed ||= packet[i] !== empty;
      packet[i] = empty;
    }
    at = end;
    return true;
  };
  if (!blank(false) || at + 4 > packet.length) return changed;
  const count = view.getUint32(at, true);
  at += 4;
  for (let i = 0; i < count && blank(true); i += 1);
  return changed;
}

const OGG_TABLE = Uint32Array.from({ length: 256 }, (_, byte) => {
  let value = byte << 24;
  for (let bit = 0; bit < 8; bit += 1) value = (value & 0x8000_0000) !== 0 ? (value << 1) ^ 0x04c1_1db7 : value << 1;
  return value >>> 0;
});

function oggChecksum(page: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < page.length; i += 1) sum = ((sum << 8) ^ OGG_TABLE[((sum >>> 24) ^ page[i]) & 0xff]) >>> 0;
  return sum;
}
