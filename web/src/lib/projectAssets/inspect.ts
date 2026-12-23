/**
 * Checks on the bytes of an uploaded file, before it is stored (#10565).
 *
 * The browser's word for the type or size is not used: the API can be called directly,
 * and a stored file is opened by other people when a game is published or remixed.
 */

import { PROJECT_ASSET_LIMITS, type ProjectAssetKind } from '@/lib/config/projectAssets';
import { sniffImageMimeType } from '@/lib/engine/textureFormatGuard';
import { inspectModel } from './inspectModel';
import { AssetRefusedError } from './refused';

export { AssetRefusedError };

const refuse = (reason: string): never => {
  throw new AssetRefusedError(reason);
};

/**
 * @returns The content type to store the file under.
 * @throws {AssetRefusedError} When the file may not be stored.
 */
export function inspectAsset(kind: ProjectAssetKind, bytes: Uint8Array): string {
  if (bytes.length > PROJECT_ASSET_LIMITS.fileBytes) refuse('The file is larger than 50 MB.');
  if (kind === 'model') return inspectWholeModel(bytes);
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

function inspectWholeModel(bytes: Uint8Array): string {
  const { contentType, images } = inspectModel(bytes);
  let pixels = 0;
  images.forEach(({ bytes: image, uses }, index) => {
    // Each texture that uses an image decodes it again.
    pixels += inspectImage(image, `Image ${index + 1} in the model`) * Math.max(uses, 1);
  });
  if (pixels > PROJECT_ASSET_LIMITS.modelPixels) refuse('The images in the model are too large together. Make them smaller.');
  return contentType;
}
