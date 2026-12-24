// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AssetRefusedError, inspectAsset, withinTime } from '../inspect';
import { deflateSync } from 'node:zlib';
import { IMAGE_LIMITS, openingCost } from '../inspectImage';
import { MODEL_LIMITS } from '../inspectModel';
import { PROJECT_ASSET_LIMITS } from '@/lib/config/projectAssets';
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
    expect(refusal(png(8193, 1))).toBe('An image is 8193 x 1 pixels. The most is 8192 on each side. Make it smaller.');
    expect(refusal(jpeg(1, 9000))).toContain('1 x 9000');
    expect(refusal(png(0, 1))).toContain('damaged');
    expect(refusal(png(4, 4).subarray(0, 20))).toContain('damaged');
    expect(refusal(jpeg(4, 4).subarray(0, 12))).toContain('damaged');
    expect(refusal(new TextEncoder().encode('<svg/>'))).toContain('not a PNG or JPEG');
  });
  it('refuses a colour profile that could fill the memory', () => {
    const withProfile = (size: number) => {
      const head = Buffer.alloc(8);
      head.writeUInt32BE(size, 0);
      head.write('iCCP', 4);
      // Another chunk comes first: 4 bytes of length, its type, 1 byte of data, a checksum.
      const other = Buffer.concat([Buffer.from([0, 0, 0, 1]), Buffer.from('tEXta'), Buffer.alloc(4)]);
      return Buffer.concat([png(1, 1), other, head, Buffer.alloc(size + 4)]);
    };
    expect(refusal(withProfile(IMAGE_LIMITS.MAX_COLOUR_PROFILE))).toBeNull();
    expect(refusal(withProfile(IMAGE_LIMITS.MAX_COLOUR_PROFILE + 1))).toContain('colour profile');
  });
});

// What the engine's decoders take minutes for. `image_inspect_tests.rs` has the same files.
describe('images that are small and slow', () => {
  const segment = (kind: number, data: Uint8Array) =>
    Buffer.concat([Buffer.from([0xff, kind, (data.length + 2) >> 8, (data.length + 2) & 255]), data]);
  /** A JPEG with this many scans of three colours, and nothing in them. */
  const scans = (side: number, count: number, before: Uint8Array = Buffer.alloc(0)) => Buffer.concat([
    Buffer.from([0xff, 0xd8]), before,
    segment(0xc2, Buffer.from([8, side >> 8, side & 255, side >> 8, side & 255, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0])),
    ...Array.from({ length: count }, () => segment(0xda, Buffer.from([3, 1, 0, 2, 0, 3, 0, 0, 0, 0]))),
  ]);
  const xmp = segment(0xe1, Buffer.concat([Buffer.from('http://ns.adobe.com/xmp/extension/\0'), Buffer.alloc(40, 'a')]));
  const many = (part: Uint8Array, count: number) => Buffer.alloc(part.length * count, part);
  const comment = Buffer.from([0xff, 0xfe, 0, 2]);

  it.each([
    ['XMP segments', scans(8, 1, many(xmp, 160)), scans(8, 1, many(xmp, 16_000))],
    ['XMP segments after stray bytes', scans(8, 1, Buffer.concat([comment, Buffer.from('?'), many(comment, 1_000)])), scans(8, 1, Buffer.concat([comment, Buffer.from('?'), many(xmp, 1_000), many(comment, 200_000)]))],
    ['scans', scans(8192, 5), scans(8192, 11)],
    ['Huffman tables', scans(8, 1, segment(0xc4, Buffer.alloc(400))), scans(8, 1, many(segment(0xc4, Buffer.alloc(65_000)), 100))],
  ])('refuses too many %s', (_name, few, tooMany) => {
    expect(refusal(few)).toBeNull();
    expect(refusal(tooMany)).toBe('An image takes too long to read. Save it again as PNG or JPEG, without extra data.');
  });

  it('charges a colour profile for what it unpacks to', () => {
    const withProfile = (size: number) => {
      const data = Buffer.concat([Buffer.from('p\0\0'), deflateSync(Buffer.alloc(size))]);
      const head = Buffer.alloc(8);
      head.writeUInt32BE(data.length, 0);
      head.write('iCCP', 4);
      const whole = png(1, 1);
      return Buffer.concat([whole.subarray(0, 33), head, data, Buffer.alloc(4), whole.subarray(33)]);
    };
    expect(refusal(withProfile(IMAGE_LIMITS.MAX_UNPACKED_PROFILE))).toBeNull();
    expect(refusal(withProfile(IMAGE_LIMITS.MAX_UNPACKED_PROFILE + 1))).toContain('colour profile');
    // 400 small textures with an ordinary one can be used together.
    expect(openingCost(withProfile(3144)) * 400).toBeLessThan(IMAGE_LIMITS.MAX_IMAGE_BYTES / 4);
  });
});

describe('models', () => {
  // The engine's tests read the same file (`gltf_inspect_tests.rs`).
  interface Case {
    name: string; set: Record<string, unknown>; refused: string | null;
    glb?: { cut?: number; shorter?: number; empty?: boolean };
  }
  const { base, cases, limits, texts } = JSON.parse(readFileSync(
    fileURLToPath(new URL('../../../../../engine/src/core/gltf_cases.json', import.meta.url)), 'utf8',
  )) as { base: Record<string, unknown>; cases: Case[]; limits: Record<string, number>; texts: Record<string, string> };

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

  /** The file of a case, as `about` in the shared file describes it. */
  function fileOf({ set, glb: container }: Case): Uint8Array {
    if (!container) return encode(changed(set));
    const data = Buffer.from((base.buffers as { uri: string }[])[0].uri.split(',')[1], 'base64');
    const model = changed({ ...set, '/buffers/0/uri': null });
    const file = glb(model, container.empty ? undefined : data.subarray(0, data.length - (container.shorter ?? 0)));
    return file.subarray(0, file.length - (container.cut ?? 0));
  }

  it.each(cases)('$name', (one) => {
    let problem: AssetRefusedError | null = null;
    try {
      inspectAsset('model', fileOf(one));
    } catch (error) {
      if (!(error instanceof AssetRefusedError)) throw error;
      problem = error;
    }
    expect(problem?.code ?? null).toBe(one.refused);
    if (!problem || problem.code === 'ktx2') return;
    // The engine says the same, without a capital and a full stop.
    const text = texts[problem.code] ?? texts[`${problem.code}: ${one.name}`];
    expect(problem.message).toBe(`${text[0].toUpperCase()}${text.slice(1)}.`);
  });

  // A rule without a shared case would be missing on one side, and no case would show it.
  it('has the rules of the engine', () => {
    const codes = (...paths: string[]) => {
      const source = paths.map((path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')).join('\n');
      return new Set([...source.matchAll(/(?:\b(?:refuse|damaged)(?:::<\w+>)?\(|return \[)\s*["'](\w+)["']/g)].map(([, code]) => code));
    };
    const engine = codes(...['gltf_file', 'gltf_inspect', 'gltf_animations', 'image_inspect'].map((file) => `../../../../../engine/src/core/${file}.rs`));
    const server = codes('../inspectModel.ts', '../inspectImage.ts');
    expect(engine.size).toBeGreaterThan(30);
    // `asset_import_guard.rs` refuses this one, with a type instead of a code.
    expect([...server].filter((code) => !engine.has(code)).sort()).toEqual(['ktx2']);
    expect([...engine].filter((code) => !server.has(code)).sort()).toEqual([]);
  });

  it('has the limits of the engine', () => {
    expect({ ...MODEL_LIMITS, ...IMAGE_LIMITS, MAX_IMAGE_SIDE: PROJECT_ASSET_LIMITS.imageSide }).toEqual(limits);
  });

  it('counts the JSON before it is parsed', () => {
    const nodes = (count: number) => new TextEncoder().encode(`{"asset":{"version":"2.0"},"nodes":[${Array(count).fill('{}').join()}]}`);
    expect(refusal(nodes(MODEL_LIMITS.MAX_JSON_OBJECTS), 'model')).toContain('too many separate parts');
    expect(refusal(nodes(MODEL_LIMITS.MAX_OBJECTS + 1), 'model')).toContain('10001 nodes');
    const numbers = `{"asset":{"version":"2.0"},"extras":[0${',0'.repeat(MODEL_LIMITS.MAX_JSON_VALUES)}]}`;
    expect(refusal(new TextEncoder().encode(numbers), 'model')).toContain('too many separate parts');
    const text = JSON.stringify({ asset: { version: '2.0', generator: '{[,\\"'.repeat(MODEL_LIMITS.MAX_JSON_OBJECTS) } });
    expect(refusal(new TextEncoder().encode(text), 'model')).toBeNull();
  });

  /** A model whose triangles all meet in one point. */
  function cone(triangles: number, sharesVertices: boolean, material: unknown = { normalTexture: { index: 0 } }): Uint8Array {
    const ring = (n: number) => [Math.cos((n / triangles) * 2 * Math.PI), Math.sin((n / triangles) * 2 * Math.PI), 0];
    const each = Array.from({ length: triangles }, (_, n) => n);
    const positions = sharesVertices
      ? [[0, 0, 1], ...each.map(ring), ring(triangles)]
      : each.flatMap((n) => [[-0, 0, 1], ring(n), ring(n + 1)]);
    const indices = sharesVertices ? each.flatMap((n) => [0, n + 1, n + 2]) : positions.map((_, n) => n);
    const image = png(1, 1);
    const data = Buffer.concat([Buffer.from(new Float32Array(positions.flat()).buffer), Buffer.from(new Uint32Array(indices).buffer), image]);
    const start = positions.length * 12;
    return glb({
      asset: { version: '2.0' }, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], materials: [material],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
      textures: [{ source: 0 }], images: [{ bufferView: 2, mimeType: 'image/png' }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: positions.length, type: 'VEC3', min: [-1, -1, 0], max: [1, 1, 1] },
        { bufferView: 1, componentType: 5125, count: indices.length, type: 'SCALAR' },
      ],
      bufferViews: [[0, start], [start, indices.length * 4], [start + indices.length * 4, image.length]]
        .map(([byteOffset, byteLength]) => ({ buffer: 0, byteOffset, byteLength })),
      buffers: [{ byteLength: data.length }],
    }, data);
  }

  it.each([true, false])('refuses a point where too many triangles meet (shared vertices: %s)', (shares) => {
    expect(refusal(cone(MODEL_LIMITS.MAX_FAN, shares), 'model')).toBeNull();
    expect(refusal(cone(MODEL_LIMITS.MAX_FAN + 1, shares), 'model')).toContain('meet in one point');
    expect(refusal(cone(MODEL_LIMITS.MAX_FAN + 1, shares, {}), 'model')).toBeNull();
  });

  // Before, it compared all objects of one name for each channel: 70 seconds for 12 MB.
  it('checks many animations of one name at once', () => {
    const nodes = base.nodes as unknown[];
    const many = Array.from({ length: 4_900 }, () => ({ name: 'a', mesh: 0 }));
    const channel = { sampler: 3, target: { node: nodes.length, path: 'weights' } };
    const [animation] = base.animations as { samplers: unknown[] }[];
    const file = encode(changed({
      '/nodes': [...nodes, ...many], '/scenes/1/nodes': many.map((_, n) => nodes.length + n),
      '/meshes/3': { primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, targets: [{ POSITION: 7 }] }] },
      ...Object.fromEntries(many.map((_, n) => [`/nodes/${nodes.length + n}/mesh`, 3])),
      '/animations/0': { ...animation, channels: Array(200_000).fill(channel) },
    }));
    const started = performance.now();
    expect(refusal(file, 'model')).toBeNull();
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  // Before, one escape turned every byte of the address into a number of its own: 1.3 GB.
  it('decodes a long address without a copy of each byte', () => {
    const [, data] = (base.buffers as { uri: string }[])[0].uri.split(',');
    const long = `data:application/octet-stream;base6%34,${data.replace(/=+$/, '')}${'A'.repeat(20 * 1024 * 1024)}`;
    const file = encode(changed({ '/buffers/0/uri': long.slice(0, long.length - ((long.length - long.indexOf(',') - 1) % 4)) }));
    const before = process.memoryUsage().rss;
    expect(refusal(file, 'model')).toBeNull();
    expect(process.memoryUsage().rss - before).toBeLessThan(400 * 1024 * 1024);
  });

  it('reads the binary part of a GLB', () => {
    const [kind, data] = (base.buffers as { uri: string }[])[0].uri.split(',');
    expect(kind).toContain('base64');
    const binary = Buffer.from(data, 'base64');
    const model = changed({ '/buffers/0/uri': null });
    expect(inspectAsset('model', glb(model, binary))).toBe('model/gltf-binary');
    expect(refusal(glb(model, binary.subarray(0, -4)), 'model')).toContain('part of its data is missing');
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
    // An image that no texture uses is never decoded.
    expect(refusal(withImages(3, 2, png(8192, 8192)), 'model')).toBeNull();
    expect(refusal(withImages(1, 3, png(8192, 8192)), 'model')).toContain('too large together');
    expect(refusal(withImages(1, 1, png(9000, 1)), 'model')).toMatch(/^Image 1 of the model is 9000 x 1/);
  });

  /** Textures that each have an image of their own, all with the same bytes: parts without content. */
  function texturesOfOneImage(textures: number, image: Uint8Array, type: string): Uint8Array {
    const each = <T,>(make: (index: number) => T) => Array.from({ length: textures }, (_, index) => make(index));
    return glb({
      asset: { version: '2.0' }, buffers: [{ byteLength: image.length }], bufferViews: [{ buffer: 0, byteLength: image.length }],
      images: each(() => ({ bufferView: 0, mimeType: type })), textures: each((source) => ({ source })),
    }, image);
  }
  const emptyParts = (bytes: number) => {
    const whole = png(1, 1);
    const count = Math.floor(bytes / 12);
    const parts = Buffer.alloc(count * 12);
    for (let at = 0; at < parts.length; at += 12) parts.write('npTy', at + 4, 'latin1');
    return Buffer.concat([whole.subarray(0, 33), parts, whole.subarray(33)]);
  };

  // These took 22 seconds and 3 minutes, and were accepted.
  it.each([[100, 'image_bytes'], [1_000, 'image_bytes'], [10_000, 'image_bytes'], [10, null]])(
    'reads an image of many empty parts once for %s textures', (textures, refused) => {
      const file = texturesOfOneImage(textures, emptyParts(1_000_000), 'image/png');
      const started = performance.now();
      let code: string | null = null;
      try {
        inspectAsset('model', file);
      } catch (error) {
        code = (error as AssetRefusedError).code;
      }
      expect(code).toBe(refused);
      expect(performance.now() - started).toBeLessThan(2_000);
    });

  it('counts the empty parts of a JPEG as well', () => {
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(1_000_000, Buffer.from([0xff, 0xfe, 0, 2]))]);
    expect(refusal(texturesOfOneImage(40, jpeg, 'image/jpeg'), 'model')).toContain('take too long to read');
    expect(refusal(texturesOfOneImage(1, jpeg, 'image/jpeg'), 'model')).toContain('is damaged');
  });

  it('refuses a file that is cut short, without failing', () => {
    const file = withImages(1, 1, png(4, 4));
    for (let end = 0; end < file.length; end += 1) expect(refusal(file.subarray(0, end), 'model')).not.toBeNull();
  });
});

describe('a check that takes too long', () => {
  it('is stopped, and refuses the file', () => {
    const started = performance.now();
    expect(() => withinTime(() => { for (;;); }, 50)).toThrow(AssetRefusedError);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it('leaves the result and the errors of others as they are', () => {
    expect(withinTime(() => 'image/png', 1_000)).toBe('image/png');
    const error = new AssetRefusedError('No.', 'mode');
    expect(() => withinTime(() => { throw error; }, 1_000)).toThrow(error);
  });
});
