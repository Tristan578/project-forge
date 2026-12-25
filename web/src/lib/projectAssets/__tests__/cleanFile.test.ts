// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { exifTurn, uprightPhoto } from '@/lib/assets/uprightPhoto';
import { cleanFile } from '../clean/cleanFile';
import { AssetRefusedError, inspectAsset } from '../inspect';
import fixtures from './cleanFixtures.json';
import { glb, png } from './files';

// Made with Pillow and ffmpeg, each with the word SECRET in every place these write. `clean`
// is the hash of what `cleanFile` gave when these programs found the same pixels and samples
// in it as in the original (for the MP3, the same packets: its ID3v1 title makes ffmpeg guess
// another end). After a change, compare them again.
const files = Object.entries(fixtures).map(([name, { file, clean }]) => [name, new Uint8Array(Buffer.from(file, 'base64')), clean] as const);
const file = (name: keyof typeof fixtures) => new Uint8Array(Buffer.from(fixtures[name].file, 'base64'));
const has = (bytes: Uint8Array, text: string) => Buffer.from(bytes).includes(text);

describe('cleaning a file', () => {
  it.each(files)('takes everything but the content out of %s', (_name, bytes, clean) => {
    const original = bytes.slice();
    const result = cleanFile(bytes);
    expect(createHash('sha256').update(result).digest('hex')).toBe(clean);
    expect(has(result, 'SECRET')).toBe(false);
    expect(bytes).toEqual(original);
    // The server asks whether there is anything to take out, with the same function.
    expect(cleanFile(result)).toBe(result);
  });

  it('keeps the author and the names of a model, and its JSON as it was', () => {
    const before = file('model.glb');
    const after = cleanFile(before);
    expect(after).toHaveLength(before.length);
    const jsonLength = new DataView(before.buffer).getUint32(12, true);
    expect(after.slice(0, 20 + jsonLength)).toEqual(before.slice(0, 20 + jsonLength));
    expect(has(after, 'kept author')).toBe(true);
    expect(JSON.parse(new TextDecoder().decode(cleanFile(file('model.gltf')))).asset.copyright).toBe('kept author');
  });

  it('leaves an image alone that shares its bytes with the shape', () => {
    const photo = file('photo.jpg');
    const model = (views: object[]) => new Uint8Array(glb({
      buffers: [{ byteLength: photo.length }], images: [{ bufferView: 0 }], bufferViews: [{ buffer: 0, byteLength: photo.length }, ...views],
    }, photo));
    const shared = model([{ buffer: 0, byteOffset: 8, byteLength: 12 }]);
    expect(cleanFile(shared)).toBe(shared);
    expect(has(cleanFile(model([])), 'SECRET')).toBe(false);
  });

  it('leaves alone what it does not know', () => {
    for (const bytes of [new Uint8Array(0), new Uint8Array(3), new TextEncoder().encode('{"not": closed'), new TextEncoder().encode('hello')]) {
      expect(cleanFile(bytes)).toBe(bytes);
    }
  });

  it('never fails, grows or changes its mind, however a file is damaged', () => {
    let seed = 7;
    const random = (below: number) => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
      return (seed >>> 8) % below;
    };
    for (const [name, bytes] of files) {
      for (let round = 0; round < 150; round += 1) {
        const damaged = bytes.slice(0, round % 3 === 0 ? 1 + random(bytes.length) : bytes.length);
        for (let i = 0; i < round % 5; i += 1) damaged[random(damaged.length)] = random(256);
        const once = cleanFile(damaged);
        expect(once.length, name).toBeLessThanOrEqual(damaged.length);
        expect(cleanFile(once), `${name} ${round}`).toEqual(once);
      }
    }
  });
});

describe('the server', () => {
  it('stores no file that still says more than its content', () => {
    const code = (kind: 'texture' | 'model', bytes: Uint8Array) => {
      try {
        return inspectAsset(kind, bytes);
      } catch (error) {
        return (error as AssetRefusedError).code;
      }
    };
    expect(code('texture', file('photo.jpg'))).toBe('not_clean');
    expect(code('texture', cleanFile(file('photo.jpg')))).toBe('image/jpeg');
    expect(code('texture', file('picture.png'))).toBe('not_clean');
    expect(code('texture', cleanFile(file('picture.png')))).toBe('image/png');
    expect(code('texture', png(4, 4))).toBe('image/png');
  });
});

describe('a photo that lies down', () => {
  it('is known by its EXIF data, in either byte order', () => {
    expect(exifTurn(file('photo.jpg'))).toBe(6);
    expect(exifTurn(cleanFile(file('photo.jpg')))).toBe(1);
    expect(exifTurn(file('picture.png'))).toBe(1);
    const exif = (order: 'II' | 'MM', turn: number) => {
      const bytes = Buffer.alloc(38);
      const [word, long] = order === 'II'
        ? [(value: number, at: number) => bytes.writeUInt16LE(value, at), (value: number, at: number) => bytes.writeUInt32LE(value, at)]
        : [(value: number, at: number) => bytes.writeUInt16BE(value, at), (value: number, at: number) => bytes.writeUInt32BE(value, at)];
      bytes.set([0xff, 0xd8, 0xff, 0xe1, 0, 34]);
      bytes.write(`Exif\0\0${order}`, 6, 'latin1');
      word(42, 14);
      long(8, 16);
      word(1, 20);
      word(0x0112, 22);
      word(3, 24);
      long(1, 26);
      word(turn, 30);
      return new Uint8Array(bytes);
    };
    for (const order of ['II', 'MM'] as const) {
      expect(exifTurn(exif(order, 8))).toBe(8);
      expect(exifTurn(exif(order, 9))).toBe(1);
    }
  });

  it('is turned before the engine and the storage get it', async () => {
    const drawImage = vi.fn();
    const canvas = { width: 0, height: 0, getContext: () => ({ drawImage }), toBlob: (done: (blob: Blob) => void) => done(new Blob(['turned'])) };
    vi.stubGlobal('document', { createElement: () => canvas });
    const decode = vi.fn(async () => ({ width: 16, height: 24, close: vi.fn() }));
    vi.stubGlobal('createImageBitmap', decode);
    const photo = new File([file('photo.jpg')], 'a.jpg', { type: 'image/jpeg' });
    const turned = await uprightPhoto(photo);
    expect(decode).toHaveBeenCalledWith(photo, { imageOrientation: 'from-image' });
    expect([canvas.width, canvas.height, turned.name, turned.type, await turned.text()]).toEqual([16, 24, 'a.jpg', 'image/jpeg', 'turned']);

    // Nothing to turn, or a browser that cannot: the file as it is.
    const upright = new File([new Uint8Array(cleanFile(file('photo.jpg')))], 'b.jpg');
    expect(await uprightPhoto(upright)).toBe(upright);
    expect(decode).toHaveBeenCalledOnce();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    decode.mockRejectedValueOnce(new Error('no'));
    expect(await uprightPhoto(photo)).toBe(photo);
    vi.unstubAllGlobals();
  });
});
