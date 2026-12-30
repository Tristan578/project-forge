/** Kilobits a second of an MP3 frame, by the four bits in its header. */
const MPEG1_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MPEG2_BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const SAMPLE_RATES = [44100, 48000, 32000];

/** @returns The length of the layer III frame that starts here, or 0 when none does. */
function frameLength(bytes: Uint8Array, at: number): number {
  const [sync, kind, format] = [bytes[at], bytes[at + 1], bytes[at + 2]];
  if (sync !== 0xff || kind === undefined || format === undefined) return 0;
  // 11 set bits, a version (1 is reserved), and layer III.
  const version = (kind >> 3) & 3;
  if ((kind & 0xe0) !== 0xe0 || version === 1 || ((kind >> 1) & 3) !== 1) return 0;
  const mpeg1 = version === 3;
  const bitrate = (mpeg1 ? MPEG1_BITRATES : MPEG2_BITRATES)[format >> 4];
  const sampleRate = SAMPLE_RATES[(format >> 2) & 3];
  if (!bitrate || !sampleRate) return 0;
  // MPEG 2 has half the rates of MPEG 1, and MPEG 2.5 a quarter.
  const rate = sampleRate / (mpeg1 ? 1 : version === 2 ? 2 : 4);
  return Math.floor(((mpeg1 ? 144 : 72) * bitrate * 1000) / rate) + ((format >> 1) & 1);
}

/**
 * Is this an MP3 that holds sound, and not only the start of one?
 *
 * The server has no decoder. An error page, a cut answer or random bytes with a right start
 * do not have frame after frame up to the end of the file, which is how a player reads it.
 */
export function isPlayableMp3(bytes: Uint8Array): boolean {
  // "ID3" and a header of 10 bytes. The last four are the length of the tag, 7 bits in each.
  const tagged = bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33;
  let at = tagged ? bytes.subarray(6, 10).reduce((size, part) => size * 128 + part, 0) + 10 : 0;
  let frames = 0;
  for (let length = frameLength(bytes, at); length > 0; length = frameLength(bytes, at)) {
    at += length;
    frames += 1;
  }
  // The shortest sound that can be asked for has 19 frames. A title may follow the last one.
  return frames >= 10 && at >= bytes.length * 0.9;
}
