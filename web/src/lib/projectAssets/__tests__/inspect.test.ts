// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AssetRefusedError, inspectAsset } from '../inspect';
import { glb, png } from './files';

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
  // The engine's tests read the same file (`gltf_inspect_tests.rs`).
  const { base, cases } = JSON.parse(readFileSync(
    fileURLToPath(new URL('../../../../../engine/src/core/gltf_cases.json', import.meta.url)), 'utf8',
  )) as { base: Record<string, unknown>; cases: { name: string; set: Record<string, unknown>; refused: string | null }[] };

  /** Put each value at its JSON pointer, or remove what is there when it is null. */
  function changed(set: Record<string, unknown>): Record<string, unknown> {
    const model = structuredClone(base);
    for (const [pointer, value] of Object.entries(set)) {
      const keys = pointer.split('/').slice(1);
      const last = keys.pop()!;
      const parent = keys.reduce<Record<string, unknown>>((at, key) => at[key] as Record<string, unknown>, model);
      if (value === null) delete parent[last];
      else parent[last] = value;
    }
    return model;
  }

  it.each(cases)('$name', ({ set, refused }) => {
    const file = new TextEncoder().encode(JSON.stringify(changed(set)));
    const said = refusal(file, 'model');
    if (refused === null) expect(said).toBeNull();
    else expect(said?.toLowerCase() ?? '').toContain(refused.toLowerCase());
  });

  it('reads the binary part of a GLB', () => {
    const [kind, data] = (base.buffers as { uri: string }[])[0].uri.split(',');
    expect(kind).toContain('base64');
    const binary = Buffer.from(data, 'base64');
    const model = changed({ '/buffers/0/uri': null });
    expect(inspectAsset('model', glb(model, binary))).toBe('model/gltf-binary');
    expect(refusal(glb(model, binary.subarray(0, -4)), 'model')).toContain('past the end');
    expect(refusal(glb(model), 'model')).toContain('binary data is missing');
  });

  it('refuses a small file that becomes a huge scene', () => {
    const nodes = base.nodes as unknown[];
    const deep = Array.from({ length: 129 }, (_, n) => (n < 128 ? { children: [nodes.length + n + 1] } : {}));
    expect(refusal(encode(changed({ '/nodes': [...nodes, ...deep], '/scenes/1/nodes': [nodes.length] })), 'model')).toContain('128 levels');
    const many = Array.from({ length: 9_990 }, () => ({}));
    expect(refusal(encode(changed({ '/nodes': [...nodes, ...many], '/scenes/1/nodes': many.map((_, n) => nodes.length + n) })), 'model')).toContain('10000 objects');
    expect(refusal(encode(changed({ '/accessors/14/count': 2 ** 24 })), 'model')).toContain('too detailed');
  });

  const encode = (model: unknown) => new TextEncoder().encode(JSON.stringify(model));
  const withImages = (count: number, textures: number, image: Uint8Array) => glb({
    asset: { version: '2.0' },
    buffers: [{ byteLength: image.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: image.length }],
    images: Array.from({ length: count }, () => ({ mimeType: 'image/png', bufferView: 0 })),
    textures: Array.from({ length: textures }, () => ({ source: 0 })),
  }, image);

  it('checks the images inside, once for each texture', () => {
    expect(refusal(withImages(2, 1, png(8192, 8192)), 'model')).toBeNull();
    expect(refusal(withImages(3, 1, png(8192, 8192)), 'model')).toContain('too large together');
    expect(refusal(withImages(1, 3, png(8192, 8192)), 'model')).toContain('too large together');
    expect(refusal(withImages(1, 1, png(9000, 1)), 'model')).toContain('Image 1 in the model is 9000 x 1');
  });

  it('refuses a file that is cut short, without failing', () => {
    const file = withImages(1, 1, png(4, 4));
    for (let end = 0; end < file.length; end += 1) expect(refusal(file.subarray(0, end), 'model')).not.toBeNull();
  });
});
