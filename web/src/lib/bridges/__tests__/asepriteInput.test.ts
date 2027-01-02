import { describe, it, expect, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { decodeInputSprite, INPUT_SPRITE_LIMITS } from '../asepriteInput';
import { asepriteFile } from './asepriteFile';

const { maxBytes, maxDimension, maxFrames } = INPUT_SPRITE_LIMITS;

function truncated(): Buffer {
  return asepriteFile().subarray(0, 140);
}

function withBytes(offset: number, value: number): Buffer {
  const file = asepriteFile();
  file.writeUInt16LE(value, offset);
  return file;
}

describe('decodeInputSprite', () => {
  it('returns the bytes of an .aseprite file, up to the size limits', () => {
    const file = asepriteFile({ width: maxDimension, height: maxDimension, frames: maxFrames });
    expect(decodeInputSprite(file.toString('base64'))).toEqual({ ok: true, bytes: file });
  });

  it.each([
    ['nothing', Buffer.alloc(0), 'sprite.base64'],
    ['a short file', Buffer.from('not a sprite'), 'not a complete'],
    ['a cut-off file', truncated(), 'not a complete'],
    ['another file magic', withBytes(4, 0x5089), 'not a complete'],
    ['no first frame', withBytes(132, 0), 'not a complete'],
    ['a sprite that is too wide', asepriteFile({ width: maxDimension + 1 }), '2049x16'],
    ['a sprite that is too high', asepriteFile({ height: maxDimension + 1 }), '32x2049'],
    ['too many frames', asepriteFile({ frames: maxFrames + 1 }), '257 frames'],
    ['too many bytes', Buffer.alloc(maxBytes + 1), 'limit is 3 MiB'],
  ])('refuses %s', (_case, file, reason) => {
    const result = decodeInputSprite(file.toString('base64'));
    expect(result).toEqual({ ok: false, error: expect.stringContaining(reason) });
  });
});
