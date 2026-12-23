// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { AssetRefusedError, inspectAsset } from '../inspect';
import { glb, png } from './files';
// The engine's tests read the same file (`asset_import_guard_tests.rs`).
import cases from './gltfCases.json';

const jpeg = (width: number, height: number) => new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xff, 0xc2, 0, 11, 8,
  height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0,
]);
const refusal = (bytes: Uint8Array, kind: 'model' | 'texture' = 'texture') => {
  try {
    inspectAsset(kind, bytes);
    return null;
  } catch (error) {
    if (!(error instanceof AssetRefusedError)) throw error;
    return error.message;
  }
};

describe('images', () => {
  it('takes the type from the bytes', () => {
    expect(inspectAsset('texture', png(8192, 1))).toBe('image/png');
    expect(inspectAsset('data_texture', jpeg(1, 8192))).toBe('image/jpeg');
  });
  it('refuses an image that is too large, damaged or something else', () => {
    expect(refusal(png(8193, 1))).toBe('The image is 8193 x 1 pixels. The most is 8192 on each side.');
    expect(refusal(jpeg(1, 9000))).toContain('1 x 9000');
    expect(refusal(png(0, 1))).toBe('The image is damaged.');
    expect(refusal(png(4, 4).subarray(0, 20))).toBe('The image is damaged.');
    expect(refusal(jpeg(4, 4).subarray(0, 12))).toBe('The image is damaged.');
    expect(refusal(new TextEncoder().encode('<svg/>'))).toContain('not a PNG or JPEG');
  });
});

describe('models', () => {
  it.each(cases)('$name', ({ gltf, stored }) => {
    expect(refusal(glb(gltf), 'model') === null).toBe(stored);
    expect(refusal(new TextEncoder().encode(JSON.stringify(gltf)), 'model') === null).toBe(stored);
  });

  const withImages = (count: number, image: Uint8Array) => glb({
    buffers: [{ byteLength: image.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: image.length }],
    images: Array.from({ length: count }, () => ({ mimeType: 'image/png', bufferView: 0 })),
  }, image);

  it('checks the images inside', () => {
    expect(inspectAsset('model', withImages(2, png(8192, 8192)))).toBe('model/gltf-binary');
    expect(refusal(withImages(3, png(8192, 8192)), 'model')).toContain('too large together');
    expect(refusal(withImages(1, png(9000, 1)), 'model')).toContain('Image 1 in the model is 9000 x 1');
  });

  it('refuses damaged files without failing', () => {
    const whole = withImages(1, png(4, 4));
    for (let end = 0; end < whole.length - 8; end += 1) expect(refusal(whole.subarray(0, end), 'model')).not.toBeNull();
    for (const image of [{}, { bufferView: 9 }, { bufferView: '__proto__' }, { uri: 'data:image/png,abc' }]) {
      expect(refusal(glb({ images: [image] }), 'model')).not.toBeNull();
    }
    expect(refusal(glb({ images: [{ bufferView: 0 }], bufferViews: [{ buffer: 0, byteOffset: -5, byteLength: 40 }] }, png(4, 4)), 'model')).not.toBeNull();
  });
});
