import { describe, expect, it } from 'vitest';
import { silentMp3 } from '@/test/utils/silentMp3';
import { isPlayableMp3 } from '../playableMp3';

const join = (...parts: Uint8Array[]) => new Uint8Array(parts.flatMap((part) => [...part]));
const text = (value: string) => new TextEncoder().encode(value);

describe('isPlayableMp3', () => {
  it('takes a sound, with or without a title', () => {
    expect(isPlayableMp3(silentMp3())).toBe(true);
    const title = join(text('ID3'), new Uint8Array([4, 0, 0, 0, 0, 1, 2]), new Uint8Array(130));
    expect(isPlayableMp3(join(title, silentMp3()))).toBe(true);
    expect(isPlayableMp3(join(silentMp3(), text('TAG'), new Uint8Array(125)))).toBe(true);
  });

  it('takes frames of MPEG 2, as in a small file, with and without a padding byte', () => {
    // 64 kbit/s at 22.05 kHz: 208 bytes, or 209.
    const plain = new Uint8Array(208);
    plain.set([0xff, 0xf3, 0x80, 0xc4]);
    const padded = new Uint8Array(209);
    padded.set([0xff, 0xf3, 0x82, 0xc4]);
    expect(isPlayableMp3(join(...Array.from({ length: 12 }, (_, i) => (i % 2 ? plain : padded))))).toBe(true);
  });

  it.each([
    ['no bytes', new Uint8Array()],
    ['a start and nothing after it', silentMp3().subarray(0, 417 * 3)],
    ['a right start before other bytes', join(silentMp3(12), new Uint8Array(20_000))],
    ['a title alone', join(text('ID3'), new Uint8Array(200))],
    ['set bits only', new Uint8Array(5000).fill(0xff)],
    ['a page of text', text('{"detail":"quota"}'.repeat(300))],
  ])('refuses %s', (_what, bytes) => {
    expect(isPlayableMp3(bytes)).toBe(false);
  });
});
