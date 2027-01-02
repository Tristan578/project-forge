// Synthetic rights-free GLB. Explicit little-endian writes, no downloads.
// One tetrahedron at the last node, a two-key translation animation on the
// first node, and optionally one joint at the penultimate node. All positions
// remain fixed, so the rendering probe does not depend on animation timing.
export function depthFixtureGlb(depth: number, skinned: boolean): Buffer {
  if (!Number.isInteger(depth) || depth < (skinned ? 2 : 1)) throw new Error('Invalid fixture depth');
  const chunks: Buffer[] = [];
  const bufferViews: Array<Record<string, number>> = [];
  const accessors: Array<Record<string, unknown>> = [];
  let length = 0;
  const floats = (values: number[]) => {
    const bytes = Buffer.alloc(values.length * 4);
    values.forEach((value, i) => bytes.writeFloatLE(value, i * 4));
    return bytes;
  };
  const indices = (values: number[]) => {
    const bytes = Buffer.alloc(values.length * 2);
    values.forEach((value, i) => bytes.writeUInt16LE(value, i * 2));
    return bytes;
  };
  const accessor = (bytes: Buffer, fields: Record<string, unknown>, target?: number) => {
    const padding = (4 - length % 4) % 4;
    chunks.push(Buffer.alloc(padding), bytes);
    length += padding;
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.length, ...(target ? { target } : {}) });
    length += bytes.length;
    accessors.push({ bufferView: bufferViews.length - 1, ...fields });
    return accessors.length - 1;
  };
  const position = accessor(floats([-1, 0, -1, 1, 0, -1, 0, 2, 0, 0, 0, 1]), {
    componentType: 5126, count: 4, type: 'VEC3', min: [-1, 0, -1], max: [1, 2, 1],
  }, 34962);
  const triangles = accessor(indices([0, 1, 2, 1, 3, 2, 3, 0, 2, 0, 3, 1]), {
    componentType: 5123, count: 12, type: 'SCALAR',
  }, 34963);
  const time = accessor(floats([0, 1]), { componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1] });
  const locations = accessor(floats([0, 0, 0, 0, 0, 0]), { componentType: 5126, count: 2, type: 'VEC3' });
  const attributes: Record<string, number> = { POSITION: position };
  let skins: Array<Record<string, unknown>> | undefined;
  if (skinned) {
    attributes.JOINTS_0 = accessor(Buffer.alloc(16), { componentType: 5121, count: 4, type: 'VEC4' }, 34962);
    attributes.WEIGHTS_0 = accessor(floats(Array.from({ length: 16 }, (_, i) => i % 4 === 0 ? 1 : 0)), {
      componentType: 5126, count: 4, type: 'VEC4',
    }, 34962);
    const inverseBindMatrices = accessor(floats(Array.from({ length: 16 }, (_, i) => i % 5 === 0 ? 1 : 0)), {
      componentType: 5126, count: 1, type: 'MAT4',
    });
    skins = [{ joints: [depth - 2], skeleton: depth - 2, inverseBindMatrices }];
  }
  const nodes = Array.from({ length: depth }, (_, i) => ({
    name: `node-${i}`,
    ...(i + 1 < depth ? { children: [i + 1] } : { mesh: 0, ...(skinned ? { skin: 0 } : {}) }),
  }));
  const data = Buffer.concat(chunks);
  const doc = {
    asset: { version: '2.0', generator: 'SpawnForge synthetic depth measurement' },
    scene: 0, scenes: [{ nodes: [0] }], nodes,
    ...(skins ? { skins } : {}),
    extensionsUsed: ['KHR_materials_unlit'],
    materials: [{ doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [1, 0, 1, 1] }, extensions: { KHR_materials_unlit: {} } }],
    meshes: [{ primitives: [{ attributes, indices: triangles, material: 0 }] }],
    animations: [{ name: 'Depth probe', channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }],
      samplers: [{ input: time, output: locations, interpolation: 'LINEAR' }] }],
    accessors, bufferViews, buffers: [{ byteLength: data.length }],
  };
  const pad = (bytes: Buffer, fill: number) => Buffer.concat([bytes, Buffer.alloc((4 - bytes.length % 4) % 4, fill)]);
  const json = pad(Buffer.from(JSON.stringify(doc)), 0x20);
  const bin = pad(data, 0);
  const words = (...values: number[]) => {
    const bytes = Buffer.alloc(values.length * 4);
    values.forEach((value, i) => bytes.writeUInt32LE(value, i * 4));
    return bytes;
  };
  return Buffer.concat([words(0x46546c67, 2, 12 + 8 + json.length + 8 + bin.length),
    words(json.length, 0x4e4f534a), json, words(bin.length, 0x004e4942), bin]);
}
