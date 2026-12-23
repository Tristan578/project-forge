/**
 * Checks on the bytes of an uploaded file, before it is stored (#10565).
 *
 * The browser's word for the type or size is not used: the API can be called directly,
 * and a stored file is opened by other people when a game is published or remixed.
 */

import { PROJECT_ASSET_LIMITS, type ProjectAssetKind } from '@/lib/config/projectAssets';
import { sniffImageMimeType } from '@/lib/engine/textureFormatGuard';
import { inspectImage } from './inspectImage';
import { inspectModel } from './inspectModel';
import { AssetRefusedError, refuse } from './refused';

export { AssetRefusedError };

/**
 * @returns The content type to store the file under.
 * @throws {AssetRefusedError} When the file may not be stored.
 */
export function inspectAsset(kind: ProjectAssetKind, bytes: Uint8Array): string {
  if (bytes.length > PROJECT_ASSET_LIMITS.fileBytes) refuse('too_large', 'the file is larger than 50 MB');
  if (kind === 'model') return inspectModel(bytes);
  const type = sniffImageMimeType(bytes) ?? refuse('image_type', 'the image is not a PNG or JPEG file');
  inspectImage(bytes, type);
  return type;
}
