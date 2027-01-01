/**
 * Reads the size of a JPEG from its bytes, without decoding it. It uses nothing of Node or
 * of the browser, so that everything that reads such a size can use it.
 */

/** Without a length, and none belongs before the picture: TEM, RST0 to RST7, SOI, EOI, SOS. */
const isOutOfPlace = (marker: number) => marker <= 0x01 || (marker >= 0xd0 && marker <= 0xda);

/**
 * Each segment has to begin where the last one ends. A reader that looks for the next marker
 * instead, or takes the bytes after a marker without a length for one, can land in a comment,
 * where a file can claim any size. So this is stricter than the decoders are.
 *
 * @returns `null` when it is not a JPEG that can be read this way.
 */
export function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  const pair = (at: number) => bytes[at] * 256 + bytes[at + 1];
  if (pair(0) !== 0xffd8) return null;
  for (let at = 2; at + 9 <= bytes.length;) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      // Fill bytes may come before a marker.
      at += 1;
      continue;
    }
    if (isOutOfPlace(marker)) return null;
    // SOF0 to SOF15 hold the size; C4, C8 and CC in that range are other things.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: pair(at + 5), width: pair(at + 7) };
    }
    const length = pair(at + 2);
    if (length < 2) return null;
    at += 2 + length;
  }
  return null;
}
