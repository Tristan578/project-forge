import 'server-only';

/**
 * Limits for a sprite a client sends in. The byte cap keeps the base64 form
 * (a third larger) under the 4.5 MB that a request to the server may carry.
 */
export const INPUT_SPRITE_LIMITS = {
  maxBytes: 3 * 1024 * 1024,
  maxDimension: 2048,
  maxFrames: 256,
} as const;

const HEADER_BYTES = 128;
const FILE_MAGIC = 0xa5e0;
const FRAME_MAGIC = 0xf1fa;

/**
 * Decode the bytes of an existing `.aseprite` file and check them before
 * Aseprite opens them (#10283): its size, and the parts of the header that say
 * what it is and how big the picture is. Aseprite opens many formats by
 * content or extension; only its own is accepted here.
 */
export function decodeInputSprite(
  base64: string | undefined,
): { ok: true; bytes: Buffer } | { ok: false; error: string } {
  if (!base64) {
    return { ok: false, error: 'This operation needs an existing sprite. Send the .aseprite file as sprite.base64.' };
  }
  const { maxBytes, maxDimension, maxFrames } = INPUT_SPRITE_LIMITS;
  // Four characters carry three bytes, so an oversized text is not decoded.
  if (base64.length > Math.ceil(maxBytes / 3) * 4) {
    return { ok: false, error: `The sprite is too large. The limit is ${maxBytes / 1024 / 1024} MiB.` };
  }
  const bytes = Buffer.from(base64, 'base64');
  if (
    bytes.length < HEADER_BYTES + 6
    || bytes.readUInt32LE(0) !== bytes.length
    || bytes.readUInt16LE(4) !== FILE_MAGIC
    || bytes.readUInt16LE(HEADER_BYTES + 4) !== FRAME_MAGIC
  ) {
    return { ok: false, error: 'The sprite is not a complete .aseprite file.' };
  }
  const frames = bytes.readUInt16LE(6);
  const width = bytes.readUInt16LE(8);
  const height = bytes.readUInt16LE(10);
  if (width > maxDimension || height > maxDimension || frames > maxFrames) {
    return {
      ok: false,
      error: `The sprite is too large: ${width}x${height} pixels, ${frames} frames. `
        + `The limit is ${maxDimension}x${maxDimension} and ${maxFrames} frames.`,
    };
  }
  return { ok: true, bytes };
}
