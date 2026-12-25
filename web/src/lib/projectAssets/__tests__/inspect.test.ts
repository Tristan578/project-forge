// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { AssetRefusedError, inspectAsset, withinTime } from '../inspect';
import { deflateSync, inflateRawSync } from 'node:zlib';
import { deflateCost, DEFLATE_COSTS } from '../deflateWork';
import { IMAGE_COSTS, IMAGE_LIMITS, workOf } from '../inspectImage';
import { jpegSize } from '../jpegSize';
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
    ['XMP segments before others', scans(8, 1, many(comment, 1_000)), scans(8, 1, Buffer.concat([many(xmp, 1_000), many(comment, 200_000)]))],
    ['XMP segments after stray bytes', scans(8, 1), scans(8, 1, Buffer.concat([comment, Buffer.from('?'), many(xmp, 16_000)]))],
    ['scans', scans(8192, 5), scans(8192, 11)],
    ['bytes in its scans', scans(8192, 8), Buffer.concat([scans(8192, 8), Buffer.alloc(40_000_000)])],
    ['Huffman tables', scans(8, 1, segment(0xc4, Buffer.alloc(400))), scans(8, 1, many(segment(0xc4, Buffer.alloc(65_000)), 100))],
  ])('refuses too many %s', (_name, few, tooMany) => {
    expect(refusal(few)).toBeNull();
    expect(refusal(tooMany)).toBe('An image takes too long to read. Make it smaller, or save it again as PNG or JPEG without extra data.');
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
    expect(workOf(withProfile(3144)).opening * 400).toBeLessThan(IMAGE_LIMITS.MAX_IMAGE_BYTES / 4);
  });
});

// `deflate_work_tests.rs` has the same streams.
describe('the work in compressed pixels', () => {
  /** A zlib stream of numbers with this many bits each, the lowest first. */
  const stream = (...parts: [value: number, bits: number][]) => {
    const digits = parts.map(([value, bits]) => [...value.toString(2).padStart(bits, '0')].reverse().join('')).join('');
    const bytes = digits.match(/.{1,8}/g)!.map((byte) => parseInt([...byte.padEnd(8, '0')].reverse().join(''), 2));
    return Uint8Array.from([0x78, 1, ...bytes, 0, 0, 0, 0]);
  };
  const emptyBlock = (last: boolean): [number, number][] => [
    [Number(last) + 4, 3], [32 + (14 << 10), 14],
    ...[16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1].map((symbol): [number, number] => [symbol === 18 ? 1 : symbol < 2 ? 2 : 0, 3]),
    [3, 2], [127 << 1, 8], [(117 - 11) << 1, 8], [63, 6], [1, 1],
  ];
  const work = (bytes: Uint8Array) => deflateCost(bytes, Infinity) - DEFLATE_COSTS.BYTE_COST * bytes.length;
  const { BLOCK_COST, PLAIN_BLOCK_COST, CODE_COST, UNKNOWN_COST } = DEFLATE_COSTS;
  const blocks = (count: number) => stream(...Array.from({ length: count }, (_, at) => emptyBlock(at === count - 1)).flat());

  it('counts every block', () => {
    expect(inflateRawSync(blocks(3).subarray(2))).toHaveLength(0);
    expect(work(blocks(1000))).toBe(1000 * (BLOCK_COST + CODE_COST));
    const others = stream([0, 8], ...[3, 0, 0xfc, 0xff, 1, 2, 3].map((byte): [number, number] => [byte, 8]),
      [3, 3], [0b1000_1110, 8], [0b100_0000, 7], [0, 5], [0, 7]);
    expect([...inflateRawSync(others.subarray(2))]).toEqual([1, 2, 3, 65, 65, 65, 65]);
    expect(work(others)).toBe(2 * PLAIN_BLOCK_COST + 4 * CODE_COST);
  });

  it.each([1, 6, 9])('follows ordinary pixels to their end, at level %i', (level) => {
    let seed = 1;
    const pixels = Uint8Array.from({ length: 300_000 }, (_, at) => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) | 0;
      const noise = Math.min(Math.clz32((seed >>> 16) & 0x7fff) - 17, 15);
      return Math.floor(at / 500) % 3 === 0 ? at % 500 : noise * noise;
    });
    const compressed = deflateSync(pixels, { level });
    const cost = work(compressed);
    expect(cost).toBeGreaterThan(BLOCK_COST);
    expect(cost).toBeLessThan(20 * BLOCK_COST + CODE_COST * pixels.length);
    // What follows the end is not read by the decoder.
    expect(work(Buffer.concat([compressed, Buffer.alloc(1000)]))).toBe(cost);
  });

  it('follows repeats from far before', () => {
    const row = (first: number) => Uint8Array.from({ length: 120 }, (_, at) => (at * at * first) % 7);
    const pixels = Buffer.concat([row(1), Buffer.alloc(12_000), row(2), row(1), Buffer.alloc(16_000, 255), row(1), row(2)]);
    const compressed = deflateSync(pixels, { level: 9 });
    const cost = work(compressed);
    expect(cost).toBeLessThan(BLOCK_COST + 1000 * CODE_COST);
    expect(work(Buffer.concat([compressed, Buffer.alloc(1000)]))).toBe(cost);
  });

  it('reads pixels that are spread over many parts as one', () => {
    const data = blocks(20);
    const whole = png(1, 1);
    const part = (bytes: Uint8Array) => {
      const head = Buffer.alloc(8);
      head.writeUInt32BE(bytes.length, 0);
      head.write('IDAT', 4);
      return Buffer.concat([head, bytes, Buffer.alloc(4)]);
    };
    const cost = (parts: Uint8Array[]) => {
      const image = Buffer.concat([whole.subarray(0, 33), ...parts.map(part)]);
      return workOf(image).opening - image.length - parts.length * IMAGE_COSTS.PIXEL_CHUNK_COST;
    };
    const bytes = Array.from(data, (byte) => Uint8Array.of(byte));
    expect(cost([data])).toBeGreaterThan(20 * BLOCK_COST);
    expect(cost(bytes)).toBe(cost([data]));
    expect(cost([new Uint8Array(0), ...bytes, new Uint8Array(0)])).toBe(cost([data]));
  });

  it('counts what it cannot follow as the worst, and ends when it is too much', () => {
    expect(work(Buffer.concat([stream(...emptyBlock(false)), Buffer.alloc(1000, 0xff)]))).toBeGreaterThan(990 * UNKNOWN_COST);
    for (const short of ['', 'x', 'x\x01', 'none']) expect(deflateCost(Buffer.from(short), Infinity)).toBeLessThan(10_000);
    expect(deflateCost(blocks(1000), 100_000)).toBeGreaterThan(100_000);
  });

  it('refuses a small image of blocks without content that many textures use', () => {
    const data = blocks(950);
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write('IDAT', 4);
    const image = Buffer.concat([png(1, 1).subarray(0, 33), head, data, Buffer.alloc(4)]);
    const used = (copies: number) => refusal(glb({
      asset: { version: '2.0' }, buffers: [{ byteLength: image.length }], bufferViews: Array(copies).fill({ buffer: 0, byteLength: image.length }),
      images: Array.from({ length: copies }, () => ({ uri: `data:image/png;base64,${image.toString('base64')}` })),
      textures: Array.from({ length: copies * MODEL_LIMITS.MAX_IMAGE_USES }, (_, at) => ({ source: at % copies })),
    }, image), 'model');
    expect(used(1)).toBeNull();
    expect(used(2)).toContain('take too long to read');
  });
});

describe('the time of all images', () => {
  /** Images without content: JPEG with 10 scans of three colours, and PNG. */
  const scan = [0xff, 0xda, 0, 12, 3, 1, 0, 2, 0, 3, 0, 0, 0, 0];
  const slow = Buffer.from([0xff, 0xd8, 0xff, 0xc2, 0, 17, 8, 16, 0, 16, 0, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0,
    ...Array.from({ length: 10 }, () => scan).flat()]);
  const model = (...images: [type: string, image: Uint8Array, uses: number][]) => refusal(new TextEncoder().encode(JSON.stringify({
    asset: { version: '2.0' },
    images: images.map(([type, image]) => ({ uri: `data:image/${type};base64,${Buffer.from(image).toString('base64')}` })),
    textures: images.flatMap(([, , uses], source) => Array.from({ length: uses }, () => ({ source }))),
  })), 'model');

  it('is added, whatever takes it', () => {
    const chunks = Buffer.alloc(80_000 * 12);
    for (let at = 4; at < chunks.length; at += 12) chunks.write('npTy', at, 'latin1');
    const many = Buffer.concat([png(1, 1).subarray(0, 33), chunks, png(1, 1).subarray(33)]);
    const [scans, large, opening] = [['jpeg', slow, 4], ['png', png(8192, 8064), 1], ['png', many, 12]] as [string, Uint8Array, number][];
    for (const two of [[scans, large], [scans, opening], [large, opening]]) expect(model(...two)).toBeNull();
    expect(model(scans, large, opening)).toContain('take too long to read');
  });
});

describe('the size of a JPEG', () => {
  const start = [0xff, 0xd8];
  const frame = (side: number) => [0xff, 0xc0, 0, 11, 8, side >> 8, side & 255, side >> 8, side & 255, 1, 1, 0x11, 0];
  /** A comment that holds the start of a frame. */
  const comment = [0xff, 0xfe, 0, 2 + 13, ...frame(4)];

  it('is that of the first frame, not one in a comment', () => {
    expect(jpegSize(Uint8Array.from([...start, ...comment, 0xff, 0xff, ...frame(16_000)]))).toEqual({ width: 16_000, height: 16_000 });
    expect(jpegSize(Uint8Array.from([...start, 0xff, 0xc4, 0, 2, ...frame(300)]))).toEqual({ width: 300, height: 300 });
  });

  // Each of these made a reader see 4 x 4, or could.
  it.each([
    ...[0x00, 0x01, 0xd0, 0xd7, 0xd8, 0xd9, 0xda].map((marker) => [marker.toString(16), [0xff, marker]] as const),
    ['a stray byte', [0x3f]] as const, ['a length of 1', [0xff, 0xfe, 0, 1]] as const,
  ])('is not read after %s', (_name, bytes) => {
    const file = Uint8Array.from([...start, 0xff, 0xfe, 0, 2, ...bytes, ...comment, ...frame(16_000)]);
    expect(jpegSize(file)).toBeNull();
    expect(refusal(file)).toContain('damaged');
  });
});

describe('sounds', () => {
  const sound = (...start: (string | number)[]) => new Uint8Array([
    ...start.flatMap((part) => (typeof part === 'string' ? [...Buffer.from(part, 'latin1')] : [part])), 0, 0, 0, 0,
  ]);
  it.each([
    ['audio/mpeg', sound('ID3')], ['audio/mpeg', sound(0xff, 0xfb, 0x90)], ['audio/wav', sound('RIFF', 1, 2, 3, 4, 'WAVE')],
    ['audio/ogg', sound('OggS')], ['audio/flac', sound('fLaC')],
  ])('takes %s from the bytes', (type, bytes) => expect(inspectAsset('audio', bytes)).toBe(type));

  it.each([[png(4, 4)], [jpeg(4, 4)], [sound('RIFF', 1, 2, 3, 4, 'WEBP')], [new Uint8Array(0)]])('refuses anything else', (bytes) => {
    expect(() => inspectAsset('audio', bytes)).toThrow('not an MP3, WAV, OGG or FLAC');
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

  it('has the costs of the engine', () => {
    const costs = (file: string) => Object.fromEntries([...readFileSync(
      fileURLToPath(new URL(`../../../../../engine/src/core/${file}.rs`, import.meta.url)), 'utf8',
    ).matchAll(/^(?:pub )?const (\w+_COST|\w+_TIME|XMP_STEP|SCAN_BLOCK): u(?:32|64) = (\d+);/gm)].map(([, name, value]) => [name, Number(value)]));
    expect(IMAGE_COSTS).toEqual(costs('image_inspect'));
    expect(DEFLATE_COSTS).toEqual(costs('deflate_work'));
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
    // The heap of this thread alone, while the decoded address is made into text. The memory of
    // the process has that of other tests in it, and has lost the numbers again by the end.
    const heap = () => process.memoryUsage().heapUsed;
    const decode = TextDecoder.prototype.decode;
    let most = 0;
    const spy = vi.spyOn(TextDecoder.prototype, 'decode').mockImplementation(function (this: TextDecoder, ...args) {
      most = Math.max(most, heap());
      return decode.apply(this, args);
    });
    const before = heap();
    expect(refusal(file, 'model')).toBeNull();
    spy.mockRestore();
    expect(most).toBeGreaterThan(0);
    expect(most - before).toBeLessThan(100 * 1024 * 1024);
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
  it.each([[64, 'image_bytes'], [65, 'image_uses'], [10_000, 'image_uses'], [10, null]])(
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
