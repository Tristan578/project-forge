/**
 * Checks on the bytes of an uploaded file, before it is stored (#10565).
 *
 * The browser's word for the type or size is not used: the API can be called directly,
 * and a stored file is opened by other people when a game is published or remixed. The
 * glTF rules are those of `inspect_gltf_bytes` in `engine/src/core/asset_import_guard.rs`;
 * `__tests__/gltfCases.json` is run against both.
 */

import { PROJECT_ASSET_LIMITS, type ProjectAssetKind } from '@/lib/config/projectAssets';
import { sniffImageMimeType } from '@/lib/engine/textureFormatGuard';

/** A file that may not be stored. The message is ours, and is shown to the person. */
export class AssetRefusedError extends Error {}

const refuse = (reason: string): never => {
  throw new AssetRefusedError(reason);
};

/**
 * @returns The content type to store the file under.
 * @throws {AssetRefusedError} When the file may not be stored.
 */
export function inspectAsset(kind: ProjectAssetKind, bytes: Uint8Array): string {
  if (bytes.length > PROJECT_ASSET_LIMITS.fileBytes) refuse('The file is larger than 50 MB.');
  if (kind === 'model') return inspectModel(bytes);
  inspectImage(bytes, 'The image');
  return sniffImageMimeType(bytes)!;
}

/** @returns The number of pixels. */
function inspectImage(bytes: Uint8Array, what: string): number {
  const type = sniffImageMimeType(bytes);
  if (type === null) return refuse(`${what} is not a PNG or JPEG file.`);
  const size = type === 'image/png' ? pngSize(bytes) : jpegSize(bytes);
  if (!size || size.width === 0 || size.height === 0) return refuse(`${what} is damaged.`);
  const { width, height } = size;
  const side = PROJECT_ASSET_LIMITS.imageSide;
  if (width > side || height > side) {
    refuse(`${what} is ${width} x ${height} pixels. The most is ${side} on each side.`);
  }
  return width * height;
}

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function pngSize(bytes: Uint8Array) {
  if (bytes.length < 24) return null;
  const view = viewOf(bytes);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function jpegSize(bytes: Uint8Array) {
  const view = viewOf(bytes);
  let at = 2;
  while (at + 9 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1];
    // Any number of 0xff bytes may fill the space before a marker.
    if (marker === 0xff) { at += 1; continue; }
    // SOF0 to SOF15 hold the size; C4, C8 and CC in that range are other things.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: view.getUint16(at + 5), width: view.getUint16(at + 7) };
    }
    at += 2 + view.getUint16(at + 2);
  }
  return null;
}

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const objects = (value: unknown): Fields[] => (Array.isArray(value) ? value.filter(isObject) : []);
const KTX2 = 'The model has a KTX2 or Basis Universal texture, which is not supported. Convert its textures to PNG or JPEG.';
const UNREADABLE = 'The file is not a readable glTF or GLB model.';

function inspectModel(bytes: Uint8Array): string {
  const isGlb = bytes.length >= 4 && Buffer.from(bytes.subarray(0, 4)).toString('latin1') === 'glTF';
  const { json, binary } = isGlb ? readGlb(bytes) : { json: bytes, binary: null };
  let model: unknown;
  try {
    model = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json));
  } catch {
    return refuse(UNREADABLE);
  }
  if (!isObject(model)) return refuse(UNREADABLE);

  const extensions = [model.extensionsUsed, model.extensionsRequired].flat()
    .concat(objects(model.textures).flatMap((texture) => Object.keys(isObject(texture.extensions) ? texture.extensions : {})));
  if (extensions.some((name) => typeof name === 'string' && name.trim().toLowerCase() === 'khr_texture_basisu')) refuse(KTX2);

  const images = objects(model.images);
  for (const image of images) {
    if (typeof image.mimeType === 'string' && baseType(image.mimeType) === 'image/ktx2') refuse(KTX2);
  }
  const uris = [...images, ...objects(model.buffers)].flatMap(({ uri }) => (typeof uri === 'string' ? [decodeUri(uri)] : []));
  for (const uri of uris) {
    if (!uri.toLowerCase().startsWith('data:')) {
      refuse(/\.ktx2$/i.test(uri.split(/[?#]/)[0]) ? KTX2
        : 'The model needs other files that are not inside it. Export it as GLB and import that.');
    }
    if (baseType(uri.slice(5).split(',')[0]) === 'image/ktx2') refuse(KTX2);
  }

  let pixels = 0;
  const views = Array.isArray(model.bufferViews) ? model.bufferViews : [];
  images.forEach((image, index) => {
    const data = imageBytes(image, views, objects(model.buffers), binary);
    if (!data) return refuse(UNREADABLE);
    pixels += inspectImage(data, `Image ${index + 1} in the model`);
  });
  if (pixels > PROJECT_ASSET_LIMITS.modelPixels) refuse('The images in the model are too large together. Make them smaller.');
  return isGlb ? 'model/gltf-binary' : 'model/gltf+json';
}

function readGlb(bytes: Uint8Array): { json: Uint8Array; binary: Uint8Array | null } {
  const view = viewOf(bytes);
  if (bytes.length < 20 || view.getUint32(4, true) !== 2 || view.getUint32(16, true) !== 0x4e4f534a) return refuse(UNREADABLE);
  const jsonEnd = 20 + view.getUint32(12, true);
  if (jsonEnd > bytes.length || jsonEnd > view.getUint32(8, true)) return refuse(UNREADABLE);
  const json = bytes.subarray(20, jsonEnd);
  if (bytes.length < jsonEnd + 8) return { json, binary: null };
  const start = jsonEnd + 8;
  return { json, binary: bytes.subarray(start, start + view.getUint32(jsonEnd, true)) };
}

/** The bytes of an image inside the model, or null when it does not say where they are. */
function imageBytes(image: Fields, views: unknown[], buffers: Fields[], binary: Uint8Array | null): Uint8Array | null {
  if (typeof image.uri === 'string') return dataUriBytes(image.uri);
  const view = typeof image.bufferView === 'number' ? views[image.bufferView] : null;
  if (!isObject(view)) return null;
  const { buffer, byteOffset = 0, byteLength } = view;
  if (typeof buffer !== 'number' || !Number.isInteger(byteOffset) || !Number.isInteger(byteLength)) return null;
  const uri = buffers[buffer]?.uri;
  const source = typeof uri === 'string' ? dataUriBytes(uri) : buffer === 0 ? binary : null;
  const start = byteOffset as number;
  return source && start >= 0 ? source.subarray(start, start + (byteLength as number)) : null;
}

function dataUriBytes(uri: string): Uint8Array | null {
  const comma = uri.indexOf(',');
  return comma > 0 && /;base64$/i.test(uri.slice(0, comma)) ? Buffer.from(uri.slice(comma + 1), 'base64') : null;
}

const baseType = (declared: string): string => declared.split(';')[0].trim().toLowerCase();

/** The engine decodes percent escapes before it looks at a uri, so `%2Ektx2` counts too. */
function decodeUri(uri: string): string {
  if (/^data:/i.test(uri)) return uri;
  return uri.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))).trim();
}
