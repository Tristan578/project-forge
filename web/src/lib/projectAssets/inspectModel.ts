/**
 * Refuses models that would stop the engine, before they are stored (#10565, #10597).
 *
 * Bevy's glTF loader indexes and unwraps what the file says, and in a browser that ends
 * the engine. So does running out of memory. The rules, limits and reasons are those of
 * `engine/src/core/gltf_inspect.rs`, where each rule says what needs it, and the tests of
 * both read `engine/src/core/gltf_cases.json`. The engine checks every model again, so a
 * rule that is missing here costs a stored file that will not load, and no more.
 */

import { PROJECT_ASSET_LIMITS } from '@/lib/config/projectAssets';
import { IMAGE_LIMITS, sizeOf, workOf, type ImageCost, type ImageWork } from './inspectImage';
import { AssetRefusedError, refuse } from './refused';

/** Named as in the engine. A test compares them. */
export const MODEL_LIMITS = {
  MAX_OBJECTS: 10_000,
  MAX_DEPTH: 128,
  /** Vertices, indices and keyframes, counted each time they are used. */
  MAX_VALUES: 2 ** 24,
  /** Names and custom data, counted each time they are copied, in bytes. */
  MAX_TEXT: 2 ** 26,
  /** Of all textures; each decodes its image again. */
  MAX_PIXELS: PROJECT_ASSET_LIMITS.modelPixels,
  /** Objects and lists in the JSON. */
  MAX_JSON_OBJECTS: 2 ** 19,
  /** Everything in the JSON. */
  MAX_JSON_VALUES: 2 ** 22,
  /** Triangles around one point, when the engine has to make tangents. */
  MAX_FAN: 1024,
  MAX_SHAPE_KEYS: 256,
  /** Textures that use one image, which is decoded for each. */
  MAX_IMAGE_USES: 64,
} as const;
const { MAX_OBJECTS, MAX_DEPTH, MAX_VALUES, MAX_TEXT, MAX_PIXELS, MAX_JSON_OBJECTS, MAX_JSON_VALUES, MAX_FAN, MAX_SHAPE_KEYS, MAX_IMAGE_USES } = MODEL_LIMITS;
const { MAX_IMAGE_BYTES, MAX_SCANNED, MAX_DECODING } = IMAGE_LIMITS;

/** The extensions that the engine's parser knows (`ENABLED_EXTENSIONS` in `gltf-json`). */
const EXTENSIONS: ReadonlySet<unknown> = new Set([
  'KHR_lights_punctual', 'KHR_materials_unlit', 'KHR_texture_transform', 'KHR_materials_transmission',
  'KHR_materials_ior', 'KHR_materials_emissive_strength',
]);
const USE_OTHER_TEXTURES = 'Use PNG or JPEG textures, and export it again';
/** What to do about an extension that changes what the rest of the file means. */
const ADVICE: ReadonlyMap<string, string> = new Map([
  ...['EXT_texture_webp', 'EXT_texture_avif', 'MSFT_texture_dds'].map((name) => [name, USE_OTHER_TEXTURES] as const),
  ...['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_meshopt_compression', 'KHR_mesh_quantization']
    .map((name) => [name, 'Export it without compression'] as const),
  ['KHR_materials_pbrSpecularGlossiness', 'Convert its materials to metallic-roughness, and export it again'],
  ['KHR_animation_pointer', 'Export it with animations of position, rotation, scale and shape keys only'],
]);
const COMPONENT_BYTES: ReadonlyMap<unknown, number> = new Map([[5120, 1], [5121, 1], [5122, 2], [5123, 2], [5125, 4], [5126, 4]]);
const COMPONENTS: ReadonlyMap<unknown, number> = new Map([
  ['SCALAR', 1], ['VEC2', 2], ['VEC3', 3], ['VEC4', 4], ['MAT2', 4], ['MAT3', 9], ['MAT4', 16],
]);
const [U8, U16, U32, F32] = [5121, 5123, 5125, 5126];
const ANY_NUMBER = [F32, 5120, U8, 5122, U16];
const [TRIANGLES, LINE_LOOP, TRIANGLE_FAN] = [4, 2, 6];
const FEWER = 'Join or remove some, or split it into several models';

type Fields = Record<string, unknown>;

const damaged = (code: string, what: string): never =>
  refuse(code, `the model is damaged: ${what}. Export it again, or download it again`);
const notGltf = (): never => damaged('not_gltf', 'it is not valid glTF');
const ktx2 = (): never => refuse(
  'ktx2', 'the model has a KTX2 or Basis Universal texture, which is not supported. Convert its textures to PNG or JPEG',
);
const dataMissing = (): never => damaged('data_missing', 'a part of its data is missing');

/**
 * @param bytes A whole GLB or JSON glTF file.
 * @returns Its content type.
 * @throws {AssetRefusedError} When the model may not be stored.
 */
export function inspectModel(bytes: Uint8Array): string {
  const isGlb = Buffer.from(bytes.subarray(0, 4)).toString('latin1') === 'glTF';
  const { json, binary } = isGlb ? readGlb(bytes) : { json: bytes, binary: null };
  checkJsonSize(json);
  let root: unknown;
  try {
    root = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(json));
  } catch {
    return notGltf();
  }
  const model = fields(root);
  try {
    new Model(model, binary).inspect();
  } catch (error) {
    // Exporting the same again would not help when an extension is the reason.
    if (error instanceof AssetRefusedError && ['not_gltf', 'animation'].includes(error.code)) blameExtension(model);
    throw error;
  }
  return isGlb ? 'model/gltf-binary' : 'model/gltf+json';
}

/** Refuse JSON that is small as text and huge once it is parsed. */
function checkJsonSize(json: Uint8Array): void {
  const [quote, escape, object, array, comma] = ['"', '\\', '{', '[', ','].map((character) => character.charCodeAt(0));
  let [objects, values] = [0, 0];
  let inText = false;
  for (let at = 0; at < json.length; at += 1) {
    const byte = json[at];
    if (byte === quote) inText = !inText;
    // Skip what is escaped: it can be a quotation mark.
    else if (inText) at += byte === escape ? 1 : 0;
    else if (byte === object || byte === array) { objects += 1; values += 1; }
    else if (byte === comma) values += 1;
    if (objects > MAX_JSON_OBJECTS || values > MAX_JSON_VALUES) {
      refuse('too_many_parts', 'the model has too many separate parts. Join meshes, remove animations, or split it into several models');
    }
  }
}

function blameExtension(root: Fields): void {
  const names = (value: unknown) => Array.isArray(value) ? value.filter((name) => typeof name === 'string') : [];
  const name = names(root.extensionsRequired).find((required) => !EXTENSIONS.has(required))
    ?? names(root.extensionsUsed).find((used) => ADVICE.has(used));
  if (name === undefined) return;
  const shown = name.replace(/\W/g, '').slice(0, 64);
  refuse('extension', `the model needs the glTF extension ${shown}, which is not supported. ${ADVICE.get(name) ?? 'Export it without that extension'}`);
}

function readGlb(bytes: Uint8Array): { json: Uint8Array; binary: Uint8Array | null } {
  const bad = () => damaged('file_size', 'a part of the file is missing');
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
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Fields : notGltf();
}
/** A list of objects, or an empty one where there is none. */
function list(value: unknown): Fields[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value.map(fields) : notGltf();
}
/** A whole number that is not negative. */
function whole(value: unknown): number {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : notGltf();
}
const wholes = (value: unknown): number[] =>
  value === undefined ? [] : Array.isArray(value) ? value.map(whole) : notGltf();
const has = (value: unknown) => value !== undefined && value !== null;

function item<T>(items: readonly T[], index: unknown): T {
  const at = whole(index);
  return at < items.length ? items[at] : notGltf();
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
        return notGltf();
      }
    }
  }
  return length;
}

/** The engine decodes percent escapes before it looks at an address, so `%2Ektx2` counts too. */
function decodeUri(uri: string): string {
  if (!uri.includes('%')) return uri;
  // An address can hold the whole file, so this is done in place.
  const bytes = Buffer.from(uri);
  let length = 0;
  for (let at = 0; at < bytes.length; at += 1) {
    const [high, low] = bytes[at] === 0x25 ? [hexDigit(bytes[at + 1]), hexDigit(bytes[at + 2])] : [-1, -1];
    if (high >= 0 && low >= 0) {
      bytes[length] = high * 16 + low;
      at += 2;
    } else bytes[length] = bytes[at];
    length += 1;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, length));
  } catch {
    return damaged('address', 'the address of a file in it is not text');
  }
}

function hexDigit(byte: number | undefined): number {
  if (byte === undefined) return -1;
  if (byte >= 0x30 && byte <= 0x39) return byte - 0x30;
  const letter = byte | 0x20;
  return letter >= 0x61 && letter <= 0x66 ? letter - 0x57 : -1;
}

const baseType = (declared: string): string => declared.split(';')[0].trim().toLowerCase();

/** A `data:` address, as the engine reads it. */
function dataUri(value: unknown): { type: string; bytes: Uint8Array } {
  if (typeof value !== 'string') return notGltf();
  const uri = decodeUri(value);
  if (!uri.startsWith('data:')) {
    refuse('other_files', 'the model needs other files that are not inside it. Export it as GLB and import that');
  }
  const comma = uri.indexOf(',');
  const head = uri.slice(5, comma);
  if (comma < 0 || !head.endsWith(';base64')) undecodable();
  return { type: head.slice(0, -7), bytes: Buffer.from(uri.slice(comma + 1), 'base64') };
}
const undecodable = (): never => damaged('undecodable', 'a part of its data cannot be decoded');

interface View { buffer: Uint8Array; source: number; offset: number; length: number; stride: number | null }
interface Accessor {
  count: number; type: unknown; component: unknown; normalized: boolean; size: number;
  view: View | null; offset: number; hasBounds: boolean;
  sparse: { count: number; indices: Elements; values: Elements } | null;
}
/** Where a list of elements is. */
interface Elements { view: View; offset: number; size: number }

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
    if (strings(root.extensionsRequired).some((name) => !EXTENSIONS.has(name))) blameExtension(root);
    fields(root.asset);
    [this.nodes, this.meshes, this.materials, this.images, this.textures, this.skins, this.animations] =
      ['nodes', 'meshes', 'materials', 'images', 'textures', 'skins', 'animations'].map((name) => list(root[name]));
  }

  inspect(): void {
    const parts = this.meshes.reduce((sum, mesh) => sum + list(mesh.primitives).length, 0);
    for (const [count, what] of [
      [this.nodes.length, 'nodes'], [parts, 'mesh parts'], [this.meshes.length, 'meshes'],
      [this.materials.length, 'materials'], [this.textures.length, 'textures'], [this.images.length, 'images'],
      [this.skins.length, 'skeletons'], [this.animations.length, 'animations'],
    ] as const) {
      if (count > MAX_OBJECTS) refuse('count', `the model has ${count} ${what}, and the most is ${MAX_OBJECTS}. ${FEWER}`);
    }
    this.readViewsAndAccessors();
    this.checkTextures();
    this.checkMeshes();
    this.checkSkins();
    this.checkScenes();
    this.checkAnimations();
  }

  /** Before anything else, so that the person is told what to change. */
  private refuseKtx2(): void {
    const { extensionsUsed, extensionsRequired, textures, images } = this.root;
    const names = [...strings(extensionsUsed), ...strings(extensionsRequired),
      ...list(textures).flatMap((texture) => has(texture.extensions) ? Object.keys(fields(texture.extensions)) : [])];
    if (names.some((name) => name.trim().toLowerCase() === 'khr_texture_basisu')) ktx2();
    for (const { mimeType, uri } of list(images)) {
      if (typeof mimeType === 'string' && baseType(mimeType) === 'image/ktx2') ktx2();
      if (typeof uri !== 'string') continue;
      const start = uri.trimStart().slice(0, 5).toLowerCase() === 'data:' ? uri.trimStart().slice(5, 200).split(',')[0] : null;
      if (start !== null ? baseType(start) === 'image/ktx2' : /\.ktx2$/i.test(decodeUri(uri).trim().split(/[?#]/)[0])) ktx2();
    }
  }

  private uses(count: number): void {
    this.values += count;
    if (this.values > MAX_VALUES) {
      refuse('detail', `the model is too detailed. The most is ${MAX_VALUES} vertices, indices and keyframes together. `
        + 'Reduce its vertices or keyframes, or split it into several models');
    }
  }

  private copiesText(bytes: number): void {
    this.text += bytes;
    if (this.text > MAX_TEXT) refuse('text', 'the names and custom data in the model are too long. Shorten them and export it again');
  }

  /** Everything lies inside its buffer, and no element reaches past the step to the next. */
  private readViewsAndAccessors(): void {
    const noBinary = () => damaged('no_binary', 'its binary data is missing');
    const sources = list(this.root.buffers).map(({ uri }) => uri);
    // The engine copies the binary part for each of these, and the format allows one.
    if (sources.filter((uri) => !has(uri)).length > 1) noBinary();
    const buffers = sources.map((uri) => {
      if (!has(uri)) return this.binary ?? noBinary();
      const { type, bytes } = dataUri(uri);
      return ['application/octet-stream', 'application/gltf-buffer'].includes(type) ? bytes : undecodable();
    });
    this.views = list(this.root.bufferViews).map((view) => {
      const buffer = item(buffers, view.buffer);
      const [offset, length] = [whole(view.byteOffset ?? 0), whole(view.byteLength)];
      if (offset + length > buffer.length) dataMissing();
      const stride = has(view.byteStride) ? whole(view.byteStride) : null;
      if (stride !== null && (stride < 4 || stride > 252)) notGltf();
      return { buffer, source: view.buffer as number, offset, length, stride };
    });
    const fits = (view: View, offset: number, size: number, count: number) => {
      const stride = view.stride ?? size;
      return count > 0 && stride >= size && (count - 1) * stride + offset + size <= view.length;
    };
    this.accessors = list(this.root.accessors).map((accessor) => {
      const component = COMPONENT_BYTES.get(accessor.componentType) ?? notGltf();
      const size = component * (COMPONENTS.get(accessor.type) ?? notGltf());
      const [count, offset] = [whole(accessor.count), whole(accessor.byteOffset ?? 0)];
      const view = has(accessor.bufferView) ? item(this.views, accessor.bufferView) : null;
      let ok = count > 0 && (view === null || fits(view, offset, size, count));
      let sparseData: Accessor['sparse'] = null;
      if (has(accessor.sparse)) {
        const sparse = fields(accessor.sparse);
        const [indices, values, changes] = [fields(sparse.indices), fields(sparse.values), whole(sparse.count)];
        if (![U8, U16, U32].includes(indices.componentType as number)) notGltf();
        sparseData = {
          count: changes,
          indices: { view: item(this.views, indices.bufferView), offset: whole(indices.byteOffset ?? 0), size: COMPONENT_BYTES.get(indices.componentType)! },
          values: { view: item(this.views, values.bufferView), offset: whole(values.byteOffset ?? 0), size },
        };
        // More changes than elements would be work that nothing counts.
        ok &&= changes <= count;
        for (const part of [sparseData.indices, sparseData.values]) ok &&= fits(part.view, part.offset, part.size, changes);
      } else if (view === null) notGltf();
      if (!ok) dataMissing();
      const isPoint = (value: unknown) => Array.isArray(value) && value.length === 3 && value.every((n) => typeof n === 'number');
      return {
        count, type: accessor.type, component: accessor.componentType, normalized: accessor.normalized === true, size,
        view, offset, sparse: sparseData, hasBounds: isPoint(accessor.min) && isPoint(accessor.max),
      };
    });
  }

  private checkTextures(): void {
    const images = new Map<unknown, { type: string; bytes: Uint8Array; same: string }>();
    for (const { source } of this.textures) {
      if (images.has(source)) continue;
      const index = whole(source);
      const image = this.readImage(item(this.images, index), index);
      // Many images can be the same bytes. Those are looked at once in each step below.
      const view = has(this.images[index].bufferView) ? this.views[this.images[index].bufferView as number] : null;
      images.set(source, { ...image, same: view ? `${view.source} ${view.offset} ${view.length} ${image.type}` : `image ${index}` });
    }
    const uses = new Map<string, number>();
    for (const { source } of this.textures) {
      const { same } = images.get(source)!;
      uses.set(same, (uses.get(same) ?? 0) + 1);
      if (uses.get(same)! > MAX_IMAGE_USES) {
        refuse('image_uses', `more than ${MAX_IMAGE_USES} textures in the model use the same image. `
          + 'Let materials share a texture, and export it again');
      }
    }
    // Each step reads more of the images than the one before, so the limit is checked before it.
    const ofEachTexture = <T,>(cost: (image: { type: string; bytes: Uint8Array; same: string }) => T, add: (cost: T) => void) => {
      const costs = new Map<string, T>();
      for (const { source } of this.textures) {
        const image = images.get(source)!;
        if (!costs.has(image.same)) {
          try {
            costs.set(image.same, cost(image));
          } catch (error) {
            if (!(error instanceof AssetRefusedError)) throw error;
            throw new AssetRefusedError(error.message.replace(/^An image/, `Image ${source as number + 1} of the model`), error.code);
          }
        }
        add(costs.get(image.same)!);
      }
    };
    const tooSlow = () => refuse('image_bytes', 'the textures in the model take too long to read. Use fewer, make them smaller, or save their images again without extra data');
    const limit = (cost: (image: { bytes: Uint8Array; same: string }) => number) => {
      let total = 0;
      ofEachTexture(cost, (more) => { if ((total += more) > MAX_IMAGE_BYTES) tooSlow(); });
    };
    limit(({ bytes }) => bytes.length);
    const works = new Map<string, ImageWork>();
    limit(({ bytes, same }) => {
      const work = workOf(bytes);
      works.set(same, work);
      return work.opening;
    });
    let [pixels, scanned, time] = [0, 0, 0];
    ofEachTexture<ImageCost>(({ bytes, type, same }) => sizeOf(bytes, type, works.get(same)!), (more) => {
      pixels += more.pixels;
      scanned += more.scanned;
      time += more.time;
    });
    if (pixels > MAX_PIXELS) {
      refuse('pixels', 'the textures in the model are too large together. Make them smaller, or use fewer');
    }
    if (scanned > MAX_SCANNED || time > MAX_DECODING) tooSlow();
  }

  private readImage({ bufferView, mimeType, uri }: Fields, index: number): { type: string; bytes: Uint8Array } {
    let image: { type: string; bytes: Uint8Array };
    if (has(bufferView) && typeof mimeType === 'string') {
      const { buffer, offset, length } = item(this.views, bufferView);
      image = { type: mimeType, bytes: buffer.subarray(offset, offset + length) };
    } else if (!has(bufferView) && has(uri)) {
      const { type, bytes } = dataUri(uri);
      image = { type: typeof mimeType === 'string' ? mimeType : type, bytes };
    } else return damaged('image_missing', 'an image has no data or no type');
    // The engine corrects `image/jpg`, which some tools write.
    const type = image.type.toLowerCase().replace(/^image\/jpg$/, 'image/jpeg');
    if (type !== 'image/png' && type !== 'image/jpeg') {
      const shown = type.replace(/[^a-z0-9/+.-]/g, '').slice(0, 40);
      refuse('image_type', `image ${index + 1} of the model is of the type ${shown}. ${USE_OTHER_TEXTURES}`);
    }
    return { type, bytes: image.bytes };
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
      if ((skinned.get(mesh) ?? has(node.skin)) !== has(node.skin)) {
        refuse('shared_mesh', 'the model uses one mesh both with a skeleton and without. Give each its own copy of the mesh');
      };
      skinned.set(mesh, has(node.skin));
    }
    this.meshes.forEach((mesh, index) => {
      if (!Array.isArray(mesh.primitives)) notGltf();
      for (const part of list(mesh.primitives)) {
        const attributes = new Map(Object.entries(fields(part.attributes)).map(([name, accessor]) => [name, item(this.accessors, accessor)]));
        const problem = this.partProblem(part, attributes, skinned.get(index) === true);
        if (problem) refuse(problem[0], `a mesh in the model cannot be used: ${problem[1]}. Export the model again`);
        this.checkPartSize(part, attributes);
        this.copiesText(this.partText(mesh, part));
      }
    });
  }

  private partText(mesh: Fields, part: Fields): number {
    const material = has(part.material) ? item(this.materials, part.material) : {};
    return textLength(mesh.name, mesh.extras, part.extras, material.name, material.extras);
  }

  /** @returns The code and the reason why the part cannot be used. */
  private partProblem(part: Fields, attributes: ReadonlyMap<string, Accessor>, skinned: boolean): [string, string] | null {
    const plain = (name: string, type: string, components: number[]) => {
      const accessor = attributes.get(name);
      return accessor !== undefined && !accessor.normalized && this.is(accessor, type, components);
    };
    const mode = has(part.mode) ? whole(part.mode) : TRIANGLES;
    if (mode > TRIANGLE_FAN) notGltf();
    if (mode === LINE_LOOP || mode === TRIANGLE_FAN) {
      return ['mode', 'it is stored as a line loop or a triangle fan, and has to be made of triangles'];
    }
    const positions = attributes.get('POSITION');
    if (!positions || !plain('POSITION', 'VEC3', [F32])) return ['no_vertices', 'it has no usable vertices'];
    if (!positions.hasBounds) notGltf();
    const vertices = positions.count;
    if ([...attributes.values()].some(({ count }) => count !== vertices)) {
      return ['short_list', 'some vertices have no texture position, normal, colour or bone'];
    }
    if ((attributes.has('NORMAL') && !plain('NORMAL', 'VEC3', [F32])) || (attributes.has('TANGENT') && !plain('TANGENT', 'VEC4', [F32]))) {
      return ['normals', 'its normals or tangents are of the wrong type'];
    }
    if (skinned) {
      const weights = attributes.get('WEIGHTS_0');
      const weighted = weights !== undefined && this.is(weights, 'VEC4', weights.normalized ? [U8, U16] : [F32]);
      if (!weighted || !plain('JOINTS_0', 'VEC4', [U8, U16])) return ['no_bones', 'it has a skeleton, but its vertices are not tied to bones'];
    }
    const targets = shapeKeys(part);
    for (const target of targets) {
      const moved = ['POSITION', 'NORMAL', 'TANGENT'].filter((name) => has(target[name])).map((name) => item(this.accessors, target[name]));
      if (moved.length === 0 || moved.some((to) => !this.is(to, 'VEC3', [F32]) || to.count !== vertices)) {
        return ['shape_key', 'a shape key does not match its vertices'];
      }
    }
    if (!has(part.indices)) return null;
    const indices = item(this.accessors, part.indices);
    if (!this.is(indices, 'SCALAR', [U8, U16, U32]) || indices.sparse) {
      return ['index_type', 'its triangles are stored in a way that is not supported'];
    }
    if (!attributes.has('NORMAL') && targets.length > 0) return ['shape_key_normals', 'it has shape keys but no normals'];
    const vertexAt = readIndices(indices);
    for (let at = 0; at < indices.count; at += 1) {
      if (vertexAt(at) >= vertices) return ['no_such_vertex', 'a triangle uses a vertex that does not exist'];
    }
    return null;
  }

  private checkPartSize(part: Fields, attributes: ReadonlyMap<string, Accessor>): void {
    const positions = attributes.get('POSITION')!;
    this.uses(positions.count * attributes.size);
    const keys = shapeKeys(part).length;
    if (keys > MAX_SHAPE_KEYS) {
      refuse('shape_keys', `a mesh in the model has ${keys} shape keys, and the most is ${MAX_SHAPE_KEYS}. Remove some`);
    }
    this.uses(positions.count * 3 * keys);
    const indices = has(part.indices) ? item(this.accessors, part.indices) : null;
    if (indices) {
      this.uses(indices.count);
      if (!attributes.has('NORMAL')) this.uses(indices.count * (attributes.size + 1));
    }
    const hasNormalMap = has(part.material) && has(item(this.materials, part.material).normalTexture);
    if (!hasNormalMap || attributes.has('TANGENT') || (part.mode ?? TRIANGLES) !== TRIANGLES) return;
    this.uses((indices ?? positions).count * 2);
    if (largestFan(positions, indices) > MAX_FAN) {
      refuse('fan', `more than ${MAX_FAN} triangles in the model meet in one point. Simplify the mesh there, or export the model with tangents`);
    }
  }

  private checkSkins(): void {
    this.skins.forEach((skin) => {
      const joints = wholes(skin.joints);
      if (!Array.isArray(skin.joints)) notGltf();
      for (const joint of joints) item(this.nodes, joint);
      this.uses(joints.length);
      if (!has(skin.inverseBindMatrices)) return;
      const matrices = item(this.accessors, skin.inverseBindMatrices);
      if (!this.is(matrices, 'MAT4', [F32]) || matrices.count < joints.length) damaged('skeleton', 'a skeleton does not match its bones');
      this.uses(matrices.count * 4);
    });
  }

  private checkAnimations(): void {
    const mismatch = () => damaged('animation', 'an animation does not match what it moves');
    let shapeKeys: ShapeKeys | undefined;
    for (const animation of this.animations) {
      const samplers = list(animation.samplers).map((sampler) => ({
        input: item(this.accessors, sampler.input), output: item(this.accessors, sampler.output), interpolation: sampler.interpolation ?? 'LINEAR',
      }));
      for (const channel of list(animation.channels)) {
        const sampler = item(samplers, channel.sampler);
        const { node, path } = fields(channel.target);
        const shape = path === 'translation' || path === 'scale' ? ['VEC3', [F32]] as const
          : path === 'rotation' ? ['VEC4', ANY_NUMBER] as const
            : path === 'weights' ? ['SCALAR', ANY_NUMBER] as const
              : mismatch();
        if (whole(node) >= this.nodes.length || !this.is(sampler.input, 'SCALAR', [F32]) || !this.is(sampler.output, shape[0], [...shape[1]])) mismatch();
        if (!['LINEAR', 'STEP', 'CUBICSPLINE'].includes(sampler.interpolation as string)) notGltf();
        // Before the keyframes are read: channels can share them.
        this.uses(sampler.input.count + sampler.output.count);
        if (path === 'weights') checkWeights(sampler, node as number, shapeKeys ??= this.allShapeKeys());
      }
    }
  }

  /**
   * Worked out once: many channels can move many objects of the same name. `checkScenes`
   * has checked the trees.
   */
  private allShapeKeys(): ShapeKeys {
    const ofMesh = this.meshes.map((mesh) =>
      list(mesh.primitives).reduce((most, part) => Math.max(most, shapeKeys(part).length), 0));
    const ofNode = this.nodes.map(({ mesh }) => has(mesh) ? item(ofMesh, mesh) : 0);
    // Each path is the names from the root down: the number of its parent's, and a name.
    const ids = new Map<string, number>();
    // For each path, the shape keys of its first object, and whether another differs.
    const paths: { keys: number; differs: boolean }[] = [];
    const places: { index: number; path: number }[] = [];
    for (const scene of list(this.root.scenes)) {
      const open = wholes(scene.nodes).map((index) => ({ index, parent: -1 }));
      for (let next = open.pop(); next; next = open.pop()) {
        const { index } = next;
        const node = this.nodes[index];
        const key = `${next.parent} ${typeof node.name === 'string' ? node.name : `GltfNode${index}`}`;
        const path = ids.get(key) ?? ids.size;
        ids.set(key, path);
        paths[path] ??= { keys: ofNode[index], differs: false };
        paths[path].differs ||= paths[path].keys !== ofNode[index];
        places.push({ index, path });
        for (const child of wholes(node.children)) open.push({ index: child, parent: path });
      }
    }
    return { ofNode, ambiguous: new Set(places.filter(({ path }) => paths[path].differs).map(({ index }) => index)) };
  }

  /** Each scene is a tree, and holds the bones of its own skeletons. */
  private checkScenes(): void {
    let objects = 0;
    const count = (more: number) => {
      objects += more;
      if (objects > MAX_OBJECTS) refuse('objects', `the model has more than ${MAX_OBJECTS} objects. ${FEWER}`);
    };
    for (const scene of list(this.root.scenes)) {
      count(1);
      const seen = new Set<number>();
      const skins = new Set<number>();
      const open = wholes(scene.nodes).map((index) => ({ index, depth: 1, pathText: 0 }));
      for (let next = open.pop(); next; next = open.pop()) {
        const { index, depth } = next;
        const node = item(this.nodes, index);
        if (seen.has(index)) damaged('not_a_tree', 'an object is in more than one place');
        seen.add(index);
        if (depth > MAX_DEPTH) refuse('depth', `the model has objects inside objects, more than ${MAX_DEPTH} levels deep. Make it flatter`);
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
        if (wholes(this.skins[skin].joints).some((joint) => !seen.has(joint))) damaged('lost_bone', 'a bone of a skeleton is not in the scene');
      }
    }
  }
}

function strings(value: unknown): string[] {
  if (value === undefined) return [];
  return Array.isArray(value) && value.every((name) => typeof name === 'string') ? value : notGltf();
}

interface ShapeKeys {
  /** How many each node has. */
  ofNode: number[];
  /** The nodes whose names, from the root down, are also those of a node with another number. */
  ambiguous: ReadonlySet<number>;
}

/** Each keyframe holds one weight for each shape key of the node. */
function checkWeights(
  { input, output, interpolation }: { input: Accessor; output: Accessor; interpolation: unknown }, node: number,
  { ofNode, ambiguous }: ShapeKeys,
): void {
  if (interpolation === 'CUBICSPLINE') {
    refuse('smooth_shape_keys', 'the model has a smooth animation of shape keys, which is not supported. Export its animations with linear keyframes');
  }
  if (ofNode[node] === 0) {
    refuse('no_shape_keys', 'an animation in the model moves the shape keys of an object that has none. Remove that part of the animation, and export the model again');
  }
  if (output.count !== input.count * ofNode[node]) {
    damaged('animated_shape_keys', 'an animation does not match the shape keys it moves');
  }
  const times = new Float32Array(input.count);
  forEachElement(input, (at, data, offset) => { times[at] = data.getFloat32(offset, true); });
  let last = -Infinity;
  for (const time of times) {
    // This is false for what is not a number too.
    if (!(last < time && time < Infinity)) damaged('key_times', 'the keyframes of an animation are not in order');
    last = time;
  }
  if (ambiguous.has(node)) {
    refuse('same_name', 'two objects in the model have the same name and different shape keys. Give them different names');
  }
}

const shapeKeys = (part: Fields): Fields[] => has(part.targets) ? list(part.targets) : [];

/** `readViewsAndAccessors` has checked that all of it is inside its buffer. */
function elementsOf({ view, offset, size }: Elements): { data: DataView; stride: number } {
  const start = view.offset + offset;
  return {
    data: new DataView(view.buffer.buffer, view.buffer.byteOffset + start, view.buffer.length - start),
    stride: view.stride ?? size,
  };
}

const wholeNumber = (data: DataView, at: number, size: number): number =>
  size === 1 ? data.getUint8(at) : size === 2 ? data.getUint16(at, true) : data.getUint32(at, true);

/** Each element that is not zero because nothing says what it is, then the changes of a sparse list. */
function forEachElement({ view, offset, size, count, sparse }: Accessor, visit: (index: number, data: DataView, at: number) => void): void {
  if (view) {
    const { data, stride } = elementsOf({ view, offset, size });
    for (let index = 0; index < count; index += 1) visit(index, data, index * stride);
  }
  if (sparse) {
    const [changed, values] = [elementsOf(sparse.indices), elementsOf(sparse.values)];
    for (let n = 0; n < sparse.count; n += 1) {
      const index = wholeNumber(changed.data, n * changed.stride, sparse.indices.size);
      if (index < count) visit(index, values.data, n * values.stride);
    }
  }
}

function readIndices({ view, offset, size }: Accessor): (at: number) => number {
  // A list that is not sparse has a view.
  if (view === null) return () => Infinity;
  const { data, stride } = elementsOf({ view, offset, size });
  return (at) => wholeNumber(data, at * stride, size);
}

/** The most triangles with an area that share a point. Vertices in the same place count as one. */
function largestFan(positions: Accessor, indices: Accessor | null): number {
  const corners = (indices ?? positions).count;
  if (corners / 3 <= MAX_FAN) return 0;
  const { count } = positions;
  const places = new Uint32Array(count * 3);
  const put = (vertex: number, data: DataView, at: number) => {
    for (let axis = 0; axis < 3; axis += 1) {
      const bits = data.getUint32(at + 4 * axis, true);
      // Minus zero is the same place as zero.
      places[vertex * 3 + axis] = bits === 0x80000000 ? 0 : bits;
    }
  };
  forEachElement(positions, put);

  // The first vertex in each place, in a hash table: a file can have millions of them.
  const size = 2 ** Math.ceil(Math.log2(count * 2));
  const table = new Int32Array(size).fill(-1);
  // So that no file can be made in which all places fall into one slot.
  const seed = Math.random() * 2 ** 32;
  const pointOf = new Uint32Array(count);
  for (let vertex = 0; vertex < count; vertex += 1) {
    const [x, y, z] = [places[vertex * 3], places[vertex * 3 + 1], places[vertex * 3 + 2]];
    const hash = Math.imul(Math.imul(Math.imul(seed ^ x ^ (x >>> 15), 0x9e3779b1) ^ y, 0x85ebca6b) ^ (y >>> 13) ^ z, 0xc2b2ae35);
    let slot = (hash ^ (hash >>> 15)) & (size - 1);
    for (;;) {
      const other = table[slot];
      if (other < 0) table[slot] = vertex;
      if (other < 0 || (places[other * 3] === x && places[other * 3 + 1] === y && places[other * 3 + 2] === z)) break;
      slot = (slot + 1) & (size - 1);
    }
    pointOf[vertex] = table[slot];
  }

  const vertexAt = indices ? readIndices(indices) : (at: number) => at;
  const triangles = new Uint32Array(count);
  let most = 0;
  for (let at = 0; at + 2 < corners; at += 3) {
    const [a, b, c] = [pointOf[vertexAt(at)], pointOf[vertexAt(at + 1)], pointOf[vertexAt(at + 2)]];
    if (a === b || b === c || c === a) continue;
    most = Math.max(most, triangles[a] += 1, triangles[b] += 1, triangles[c] += 1);
  }
  return most;
}
