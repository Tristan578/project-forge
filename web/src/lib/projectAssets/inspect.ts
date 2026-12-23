/**
 * Checks on the bytes of an uploaded file, before it is stored (#10565).
 *
 * The browser's word for the type or size is not used: the API can be called directly,
 * and a stored file is opened by other people when a game is published or remixed.
 */

import { runInNewContext } from 'node:vm';
import { PROJECT_ASSET_LIMITS, type ProjectAssetKind } from '@/lib/config/projectAssets';
import { sniffImageMimeType } from '@/lib/engine/textureFormatGuard';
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
  return withinTime(() => inspect(kind, bytes), MAX_CHECK_MS);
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
  if (kind === 'audio') return inspectAudio(bytes);
  const type = sniffImageMimeType(bytes);
  if (kind === 'skybox') {
    if (type !== 'image/png') refuse('image_type', 'the sky image is not a PNG file');
    if (bytes.length > PROJECT_ASSET_LIMITS.skyboxBytes) refuse('too_large', 'the sky image is larger than 10 MB');
  }
  if (!type) return refuse('image_type', 'the image is not a PNG or JPEG file');
  inspectImage(bytes, type);
  return type;
}

/** Browsers decode sounds by their content, so only the kind of file is checked. */
function inspectAudio(bytes: Uint8Array): string {
  const text = Buffer.from(bytes.subarray(0, 12)).toString('latin1');
  if (text.startsWith('ID3')) return 'audio/mpeg';
  if (text.startsWith('RIFF') && text.endsWith('WAVE')) return 'audio/wav';
  if (text.startsWith('OggS')) return 'audio/ogg';
  if (text.startsWith('fLaC')) return 'audio/flac';
  // An MP3 without a title starts with a frame: 11 set bits, then a layer that is not 0.
  if (bytes.length > 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x06) !== 0) return 'audio/mpeg';
  return refuse('sound_type', 'the sound is not an MP3, WAV, OGG or FLAC file');
}
