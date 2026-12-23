/**
 * Refuses models that would stop the engine, before they are stored (#10565, #10597).
 *
 * Bevy's glTF loader indexes and unwraps what the file says, and in a browser that ends
 * the engine. The rules are those of `engine/src/core/gltf_inspect.rs`, and the tests of
 * both read `engine/src/core/gltf_cases.json`. The engine checks every model again, so a
 * rule that is missing here costs a stored file that will not load, and no more.
 */

import { AssetRefusedError } from './refused';

const MAX_OBJECTS = 10_000;
const MAX_DEPTH = 128;
/** Vertices, indices and keyframes, counted each time they are used. */
const MAX_VALUES = 2 ** 24;
/** Names and custom data, counted each time they are copied, in bytes. */
const MAX_TEXT = 2 ** 26;

/** The extensions that the engine's parser knows (`ENABLED_EXTENSIONS` in `gltf-json`). */
const EXTENSIONS: ReadonlySet<unknown> = new Set([
  'KHR_lights_punctual', 'KHR_materials_unlit', 'KHR_texture_transform', 'KHR_materials_transmission',
  'KHR_materials_ior', 'KHR_materials_emissive_strength',
]);
const COMPONENT_BYTES: ReadonlyMap<unknown, number> = new Map([[5120, 1], [5121, 1], [5122, 2], [5123, 2], [5125, 4], [5126, 4]]);
const COMPONENTS: ReadonlyMap<unknown, number> = new Map([
  ['SCALAR', 1], ['VEC2', 2], ['VEC3', 3], ['VEC4', 4], ['MAT2', 4], ['MAT3', 9], ['MAT4', 16],
]);
const [U8, U16, U32, F32] = [5121, 5123, 5125, 5126];
const ANY_NUMBER = [F32, 5120, U8, 5122, U16];

const KTX2 = 'The model has a KTX2 or Basis Universal texture, which is not supported. Convert its textures to PNG or JPEG.';

type Fields = Record<string, unknown>;

function refuse(reason: string): never {
  throw new AssetRefusedError(reason);
}
const damaged = (what: string): never => refuse(`The model is damaged: ${what}. Export it again.`);
const NOT_GLTF = 'it is not valid glTF';

/** An image inside the model, and how many textures decode it. */
export interface ModelImage { bytes: Uint8Array; uses: number }

/**
 * @param bytes A whole GLB or JSON glTF file.
 * @returns The images inside. They are cut out here, but not looked at.
 * @throws {AssetRefusedError} When the model may not be stored.
 */
export function inspectModel(bytes: Uint8Array): { contentType: string; images: ModelImage[] } {
  const isGlb = Buffer.from(bytes.subarray(0, 4)).toString('latin1') === 'glTF';
  const { json, binary } = isGlb ? readGlb(bytes) : { json: bytes, binary: null };
  let root: unknown;
  try {
    root = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(json));
  } catch {
    return damaged(NOT_GLTF);
  }
  const model = new Model(fields(root), binary);
  return { contentType: isGlb ? 'model/gltf-binary' : 'model/gltf+json', images: model.inspect() };
}

function readGlb(bytes: Uint8Array): { json: Uint8Array; binary: Uint8Array | null } {
  const bad = () => damaged('its parts do not fit its size');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const total = bytes.length < 20 ? 0 : view.getUint32(8, true);
  if (total < 20 || total > bytes.length || view.getUint32(4, true) !== 2 || view.getUint32(16, true) !== 0x4e4f534a) return bad();
  const jsonEnd = 20 + view.getUint32(12, true);
  if (jsonEnd > total) return bad();
  const json = bytes.subarray(20, jsonEnd);
  if (jsonEnd === bytes.length) return { json, binary: null };
  if (jsonEnd + 8 > bytes.length || view.getUint32(jsonEnd + 4, true) !== 0x004e4942) return bad();
  const end = jsonEnd + 8 + view.getUint32(jsonEnd, true);
  return end > bytes.length ? bad() : { json, binary: bytes.subarray(jsonEnd + 8, end) };
}

// --- Reading JSON that can hold anything ---------------------------------------

function fields(value: unknown): Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Fields : damaged(NOT_GLTF);
}
/** A list of objects, or an empty one where there is none. */
function list(value: unknown): Fields[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value.map(fields) : damaged(NOT_GLTF);
}
/** A whole number that is not negative. */
function whole(value: unknown): number {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : damaged(NOT_GLTF);
}
const wholes = (value: unknown): number[] =>
  value === undefined ? [] : Array.isArray(value) ? value.map(whole) : damaged(NOT_GLTF);
const has = (value: unknown) => value !== undefined && value !== null;

function item<T>(items: readonly T[], index: unknown): T {
  const at = whole(index);
  return at < items.length ? items[at] : damaged(NOT_GLTF);
}

function textLength(...values: unknown[]): number {
  let length = 0;
  for (const value of values) {
    if (typeof value === 'string') length += Buffer.byteLength(value);
    else if (has(value)) {
      try {
        length += Buffer.byteLength(JSON.stringify(value));
      } catch {
        // Nested too deeply for either parser.
        return damaged(NOT_GLTF);
      }
    }
  }
  return length;
}

/** The engine decodes percent escapes before it looks at an address, so `%2Ektx2` counts too. */
function decodeUri(uri: string): string {
  if (!uri.includes('%')) return uri;
  const source = Buffer.from(uri);
  const out: number[] = [];
  for (let at = 0; at < source.length; at += 1) {
    const escape = source.toString('latin1', at, at + 3);
    if (/^%[0-9a-f]{2}$/i.test(escape)) {
      out.push(parseInt(escape.slice(1), 16));
      at += 2;
    } else out.push(source[at]);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(out));
  } catch {
    return damaged('the address of a file in it is not text');
  }
}

const baseType = (declared: string): string => declared.split(';')[0].trim().toLowerCase();

function dataUri(value: unknown): Uint8Array {
  if (typeof value !== 'string') return damaged(NOT_GLTF);
  const uri = decodeUri(value);
  if (!uri.startsWith('data:')) refuse('The model needs other files that are not inside it. Export it as GLB and import that.');
  const comma = uri.indexOf(',');
  if (comma < 0 || !uri.slice(0, comma).endsWith(';base64')) damaged('data in it cannot be decoded');
  return Buffer.from(uri.slice(comma + 1), 'base64');
}

interface View { buffer: Uint8Array; offset: number; length: number; stride: number | null }
interface Accessor {
  count: number; type: unknown; component: unknown; normalized: boolean; size: number;
  view: View | null; offset: number; sparse: boolean; hasBounds: boolean;
}

class Model {
  private readonly nodes: Fields[];
  private readonly meshes: Fields[];
  private readonly materials: Fields[];
  private readonly images: Fields[];
  private readonly textures: Fields[];
  private readonly skins: Fields[];
  private readonly animations: Fields[];
  private views: View[] = [];
  private accessors: Accessor[] = [];
  private values = 0;
  private text = 0;

  constructor(private readonly root: Fields, private readonly binary: Uint8Array | null) {
    this.refuseKtx2();
    for (const name of strings(root.extensionsRequired)) {
      if (!EXTENSIONS.has(name)) {
        refuse(`The model needs the glTF extension ${name.replace(/\W/g, '').slice(0, 64)}, which is not supported. Export it without compression.`);
      }
    }
    fields(root.asset);
    [this.nodes, this.meshes, this.materials, this.images, this.textures, this.skins, this.animations] =
      ['nodes', 'meshes', 'materials', 'images', 'textures', 'skins', 'animations'].map((name) => list(root[name]));
  }

  inspect(): ModelImage[] {
    const parts = this.meshes.reduce((sum, mesh) => sum + list(mesh.primitives).length, 0);
    for (const [count, what] of [
      [this.nodes.length, 'nodes'], [parts, 'mesh parts'], [this.meshes.length, 'meshes'],
      [this.materials.length, 'materials'], [this.textures.length, 'textures'], [this.images.length, 'images'],
      [this.skins.length, 'skeletons'], [this.animations.length, 'animations'],
    ] as const) {
      if (count > MAX_OBJECTS) refuse(`The model has ${count} ${what}. The most is ${MAX_OBJECTS}.`);
    }
    this.readViewsAndAccessors();
    const images = this.readImages();
    this.checkMeshes();
    this.checkSkins();
    this.checkAnimations();
    this.checkScenes();
    return images;
  }

  /** Before anything else, so that the person is told what to change. */
  private refuseKtx2(): void {
    const { extensionsUsed, extensionsRequired, textures, images } = this.root;
    const names = [...strings(extensionsUsed), ...strings(extensionsRequired),
      ...list(textures).flatMap((texture) => has(texture.extensions) ? Object.keys(fields(texture.extensions)) : [])];
    if (names.some((name) => name.trim().toLowerCase() === 'khr_texture_basisu')) refuse(KTX2);
    for (const { mimeType, uri } of list(images)) {
      if (typeof mimeType === 'string' && baseType(mimeType) === 'image/ktx2') refuse(KTX2);
      if (typeof uri !== 'string') continue;
      const start = uri.trimStart().slice(0, 5).toLowerCase() === 'data:' ? uri.trimStart().slice(5, 200).split(',')[0] : null;
      if (start !== null ? baseType(start) === 'image/ktx2' : /\.ktx2$/i.test(decodeUri(uri).trim().split(/[?#]/)[0])) refuse(KTX2);
    }
  }

  private uses(count: number): void {
    this.values += count;
    if (this.values > MAX_VALUES) {
      refuse(`The model is too detailed. The most is ${MAX_VALUES} vertices, indices and keyframes together.`);
    }
  }

  private copiesText(bytes: number): void {
    this.text += bytes;
    if (this.text > MAX_TEXT) refuse('The names and custom data in the model are too long. Shorten them and export it again.');
  }

  /** Everything lies inside its buffer, and no element reaches past the step to the next. */
  private readViewsAndAccessors(): void {
    const buffers = list(this.root.buffers).map(({ uri }) =>
      has(uri) ? dataUri(uri) : this.binary ?? damaged('its binary data is missing'));
    this.views = list(this.root.bufferViews).map((view, index) => {
      const buffer = item(buffers, view.buffer);
      const [offset, length] = [whole(view.byteOffset ?? 0), whole(view.byteLength)];
      if (offset + length > buffer.length) damaged(`block ${index} of its data reaches past the end`);
      const stride = has(view.byteStride) ? whole(view.byteStride) : null;
      if (stride !== null && (stride < 4 || stride > 252)) damaged(NOT_GLTF);
      return { buffer, offset, length, stride };
    });
    const fits = (view: View, offset: number, size: number, count: number) => {
      const stride = view.stride ?? size;
      return count > 0 && stride >= size && (count - 1) * stride + offset + size <= view.length;
    };
    this.accessors = list(this.root.accessors).map((accessor, index) => {
      const component = COMPONENT_BYTES.get(accessor.componentType) ?? damaged(NOT_GLTF);
      const size = component * (COMPONENTS.get(accessor.type) ?? damaged(NOT_GLTF));
      const [count, offset] = [whole(accessor.count), whole(accessor.byteOffset ?? 0)];
      const view = has(accessor.bufferView) ? item(this.views, accessor.bufferView) : null;
      let ok = count > 0 && (view === null || fits(view, offset, size, count));
      if (has(accessor.sparse)) {
        const sparse = fields(accessor.sparse);
        const [indices, values, changes] = [fields(sparse.indices), fields(sparse.values), whole(sparse.count)];
        if (![U8, U16, U32].includes(indices.componentType as number)) damaged(NOT_GLTF);
        ok &&= fits(item(this.views, indices.bufferView), whole(indices.byteOffset ?? 0), COMPONENT_BYTES.get(indices.componentType)!, changes)
          && fits(item(this.views, values.bufferView), whole(values.byteOffset ?? 0), size, changes);
      } else if (view === null) damaged(NOT_GLTF);
      if (!ok) damaged(`list ${index} of its data is empty or reaches past the end`);
      const isPoint = (value: unknown) => Array.isArray(value) && value.length === 3 && value.every((n) => typeof n === 'number');
      return {
        count, type: accessor.type, component: accessor.componentType, normalized: accessor.normalized === true, size,
        view, offset, sparse: has(accessor.sparse), hasBounds: isPoint(accessor.min) && isPoint(accessor.max),
      };
    });
  }

  private readImages(): ModelImage[] {
    const images = this.images.map((image, index) => {
      if (has(image.bufferView) && typeof image.mimeType === 'string') {
        const { buffer, offset, length } = item(this.views, image.bufferView);
        return { bytes: buffer.subarray(offset, offset + length), uses: 0 };
      }
      if (has(image.bufferView) || !has(image.uri)) damaged(`image ${index} has no data or no type`);
      return { bytes: dataUri(image.uri), uses: 0 };
    });
    for (const texture of this.textures) item(images, texture.source).uses += 1;
    return images;
  }

  private is(accessor: Accessor, type: string, components: number[]): boolean {
    return accessor.type === type && components.includes(accessor.component as number);
  }

  private checkMeshes(): void {
    const skinned = new Map<number, boolean>();
    for (const node of this.nodes) {
      if (has(node.skin)) item(this.skins, node.skin);
      if (!has(node.mesh)) continue;
      item(this.meshes, node.mesh);
      const mesh = node.mesh as number;
      if ((skinned.get(mesh) ?? has(node.skin)) !== has(node.skin)) damaged(`mesh ${mesh} is used both with a skeleton and without`);
      skinned.set(mesh, has(node.skin));
    }
    this.meshes.forEach((mesh, index) => {
      if (!Array.isArray(mesh.primitives)) damaged(NOT_GLTF);
      for (const part of list(mesh.primitives)) {
        const problem = this.partProblem(part, skinned.get(index) === true);
        if (problem) refuse(`Mesh ${index} in the model cannot be used: ${problem}. Export the model again.`);
        this.copiesText(this.partText(mesh, part));
      }
    });
  }

  private partText(mesh: Fields, part: Fields): number {
    const material = has(part.material) ? item(this.materials, part.material) : {};
    return textLength(mesh.name, mesh.extras, part.extras, material.name, material.extras);
  }

  private partProblem(part: Fields, skinned: boolean): string | null {
    const attributes = new Map(Object.entries(fields(part.attributes)).map(([name, index]) => [name, item(this.accessors, index)]));
    const plain = (name: string, type: string, components: number[]) => {
      const accessor = attributes.get(name);
      return accessor !== undefined && !accessor.normalized && this.is(accessor, type, components);
    };
    const positions = attributes.get('POSITION');
    if (!positions || !plain('POSITION', 'VEC3', [F32]) || !positions.hasBounds) return 'it has no usable vertices';
    const vertices = positions.count;
    if ([...attributes.values()].some(({ count }) => count !== vertices)) {
      return 'some vertices have no texture position, normal, colour or bone';
    }
    const hasNormals = attributes.has('NORMAL');
    if ((hasNormals && !plain('NORMAL', 'VEC3', [F32])) || (attributes.has('TANGENT') && !plain('TANGENT', 'VEC4', [F32]))) {
      return 'its normals or tangents are of the wrong type';
    }
    if (skinned) {
      const weights = attributes.get('WEIGHTS_0');
      const weighted = weights !== undefined && this.is(weights, 'VEC4', weights.normalized ? [U8, U16] : [F32]);
      if (!weighted || !plain('JOINTS_0', 'VEC4', [U8, U16])) return 'it has a skeleton, but its vertices are not tied to bones';
    }
    if (has(part.mode) && whole(part.mode) > 6) damaged(NOT_GLTF);

    this.uses(vertices * attributes.size);
    const targets = has(part.targets) ? list(part.targets) : [];
    for (const target of targets) {
      const moved = ['POSITION', 'NORMAL', 'TANGENT'].filter((name) => has(target[name])).map((name) => item(this.accessors, target[name]));
      if (moved.length === 0 || moved.some((to) => !this.is(to, 'VEC3', [F32]) || to.count !== vertices)) {
        return 'a shape key does not match its vertices';
      }
      this.uses(vertices * 3);
    }

    if (!has(part.indices)) return null;
    const indices = item(this.accessors, part.indices);
    if (!this.is(indices, 'SCALAR', [U8, U16, U32]) || indices.sparse) return 'its triangles are stored in a way that is not supported';
    this.uses(indices.count);
    if (!hasNormals) {
      if (targets.length > 0) return 'it has shape keys but no normals';
      this.uses(indices.count * (attributes.size + 1));
    }
    return highestIndex(indices) < vertices ? null : 'a triangle uses a vertex that does not exist';
  }

  private checkSkins(): void {
    this.skins.forEach((skin, index) => {
      const joints = wholes(skin.joints);
      if (!Array.isArray(skin.joints)) damaged(NOT_GLTF);
      for (const joint of joints) item(this.nodes, joint);
      this.uses(joints.length);
      if (!has(skin.inverseBindMatrices)) return;
      const matrices = item(this.accessors, skin.inverseBindMatrices);
      if (!this.is(matrices, 'MAT4', [F32]) || matrices.count < joints.length) damaged(`skeleton ${index} does not match its bones`);
      this.uses(matrices.count * 4);
    });
  }

  private checkAnimations(): void {
    this.animations.forEach((animation, index) => {
      const samplers = list(animation.samplers).map((sampler) =>
        ({ input: item(this.accessors, sampler.input), output: item(this.accessors, sampler.output) }));
      for (const channel of list(animation.channels)) {
        const { input, output } = item(samplers, channel.sampler);
        const { node, path } = fields(channel.target);
        const shape = path === 'translation' || path === 'scale' ? ['VEC3', [F32]] as const
          : path === 'rotation' ? ['VEC4', ANY_NUMBER] as const
            : path === 'weights' ? ['SCALAR', ANY_NUMBER] as const
              : damaged(`animation ${index} moves nothing`);
        if (whole(node) >= this.nodes.length || !this.is(input, 'SCALAR', [F32]) || !this.is(output, shape[0], [...shape[1]])) {
          damaged(`animation ${index} does not match what it moves`);
        }
        this.uses(input.count + output.count);
      }
    });
  }

  /** Each scene is a tree, and holds the bones of its own skeletons. */
  private checkScenes(): void {
    let objects = 0;
    const count = (more: number) => {
      objects += more;
      if (objects > MAX_OBJECTS) refuse(`The model has more than ${MAX_OBJECTS} objects. Join meshes, or split it into several models.`);
    };
    for (const scene of list(this.root.scenes)) {
      count(1);
      const seen = new Set<number>();
      const skins = new Set<number>();
      const open = wholes(scene.nodes).map((index) => ({ index, depth: 1, pathText: 0 }));
      for (let next = open.pop(); next; next = open.pop()) {
        const { index, depth } = next;
        const node = item(this.nodes, index);
        if (seen.has(index)) damaged(`node ${index} is in more than one place`);
        seen.add(index);
        if (depth > MAX_DEPTH) refuse(`The model has nodes more than ${MAX_DEPTH} levels deep. Make it flatter.`);
        // The loader keeps the names of a node's parents with each node.
        const pathText = next.pathText + textLength(node.name);
        this.copiesText(pathText);
        count(has(node.extensions) && has(fields(node.extensions).KHR_lights_punctual) ? 2 : 1);
        if (has(node.mesh)) {
          const mesh = item(this.meshes, node.mesh);
          const parts = list(mesh.primitives);
          count(parts.length);
          for (const part of parts) {
            this.copiesText(this.partText(mesh, part));
            if (has(node.skin)) {
              skins.add(node.skin as number);
              this.uses(wholes(item(this.skins, node.skin).joints).length);
            }
          }
        }
        for (const child of wholes(node.children)) open.push({ index: child, depth: depth + 1, pathText });
      }
      for (const skin of skins) {
        if (wholes(this.skins[skin].joints).some((joint) => !seen.has(joint))) damaged(`a bone of skeleton ${skin} is not in the scene`);
      }
    }
  }
}

function strings(value: unknown): string[] {
  if (value === undefined) return [];
  return Array.isArray(value) && value.every((name) => typeof name === 'string') ? value : damaged(NOT_GLTF);
}

function highestIndex({ view, offset, size, count }: Accessor): number {
  if (view === null) return Infinity;
  const data = new DataView(view.buffer.buffer, view.buffer.byteOffset + view.offset + offset);
  const stride = view.stride ?? size;
  let highest = 0;
  for (let at = 0, n = 0; n < count; n += 1, at += stride) {
    highest = Math.max(highest, size === 1 ? data.getUint8(at) : size === 2 ? data.getUint16(at, true) : data.getUint32(at, true));
  }
  return highest;
}
