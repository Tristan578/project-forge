/**
 * Checks on the bytes of an uploaded file, before it is stored (#10565).
 *
 * The browser's word for the type or size is not used: the API can be called directly,
 * and a stored file is opened by other people when a game is published or remixed.
 */

import { runInNewContext } from 'node:vm';
import { PROJECT_ASSET_LIMITS, type ProjectAssetKind } from '@/lib/config/projectAssets';
import { sniffImageMimeType } from '@/lib/engine/textureFormatGuard';
import { cleanFile } from './clean/cleanFile';
import { inspectImage } from './inspectImage';
import { inspectModel } from './inspectModel';
import { AssetRefusedError, refuse } from './refused';

export { AssetRefusedError };

/**
 * No file may keep the server busy for longer. The limits in the checks are meant to refuse
 * such a file at once; this is for one that they do not know. The route may take 60 s in
 * all, and has to read and copy the file as well.
 */
export const MAX_CHECK_MS = 15_000;

/**
 * @returns The content type to store the file under.
 * @throws {AssetRefusedError} When the file may not be stored.
 */
export function inspectAsset(kind: ProjectAssetKind, bytes: Uint8Array): string {
  return withinTime(() => {
    const type = inspect(kind, bytes);
    // The editor has cleaned it, so this is a tab from before that, or no editor.
    if (cleanFile(bytes) !== bytes) {
      refuse('not_clean', 'the file still says more than its content, such as where a photo was taken. Reload the editor, and import it again');
    }
    return type;
  }, MAX_CHECK_MS);
}

/** Run this, and refuse the file when it takes longer. It stops wherever it is, in any loop. */
export function withinTime<T>(check: () => T, milliseconds: number): T {
  try {
    // Nothing of the file is run: `node:vm` is the only way to stop code on its own thread.
    return runInNewContext('check()', { check }, { timeout: milliseconds }) as T;
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw error;
    return refuse('too_slow', 'the file takes too long to check. Make it simpler, or split it into several');
  }
}

function inspect(kind: ProjectAssetKind, bytes: Uint8Array): string {
  if (bytes.length > PROJECT_ASSET_LIMITS.fileBytes) refuse('too_large', 'the file is larger than 50 MB');
  if (kind === 'model') return inspectModel(bytes);
  const type = sniffImageMimeType(bytes) ?? refuse('image_type', 'the image is not a PNG or JPEG file');
  inspectImage(bytes, type);
  return type;
}
