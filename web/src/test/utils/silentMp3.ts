/** An MP3 of silence that players decode: frames of 128 kbit/s at 44.1 kHz, 26 ms each. */
export function silentMp3(frames = 40): Uint8Array<ArrayBuffer> {
  const length = 417;
  const bytes = new Uint8Array(frames * length);
  for (let i = 0; i < frames; i += 1) bytes.set([0xff, 0xfb, 0x90, 0x64], i * length);
  return bytes;
}
