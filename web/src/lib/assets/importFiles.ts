/**
 * The way into a project for every file: picked, dropped, generated or sent by the chat
 * (#10565). Each function gives the file to the engine under an id made here, and stores
 * it with the project if files are stored on this server.
 *
 * `importFiles.gate.test.ts` fails when another module sends a file to the engine itself:
 * that file would be gone after a reload.
 */

import type { ProjectAssetKind } from '@/lib/config/projectAssets';
import type { EditorState } from '@/stores/editorStore';
import type { AssetCommandResult } from '@/stores/slices/assetSlice';
import type { GeneratedAudioSink } from '@/lib/generate/attachGeneratedAudio';
import { assetPresent, keepFile, keepForDownload } from './projectAssets';
import { textureKindForSlot } from './textureKinds';

/** The store, or what a chat tool or a test has in its place. */
export type ImportTarget = Pick<EditorState,
  'importGltf' | 'loadTexture' | 'importAudio' | 'restoreAsset' | 'setCustomSkybox' | 'setTilesetImage'>;

export interface FileToImport {
  name: string;
  /** Base64, alone or as a data URL. An image needs its data URL, which names its format. */
  data: string;
}

/** `assetId` is what the scene must call the file. Without success there is no such file. */
export type ImportResult = AssetCommandResult & { assetId: string };

function finish(
  assetId: string, kind: ProjectAssetKind, file: FileToImport, result: AssetCommandResult | void,
): ImportResult {
  // Only an explicit `success: false` is a refusal.
  if (result?.success === false) return { ...result, assetId };
  keepFile(assetId, { name: file.name, kind, data: file.data });
  return { success: true, assetId };
}

/** @param targetEntityId The entity whose shape it replaces. Without one, the model is a new entity. */
export function importModel(target: ImportTarget, file: FileToImport, targetEntityId?: string): ImportResult {
  const assetId = crypto.randomUUID();
  return finish(assetId, 'model', file, target.importGltf(file.data, file.name, targetEntityId, assetId));
}

/** @param assetId Given when something else, such as a sprite sheet, names the image already. */
export function importTexture(
  target: ImportTarget, file: FileToImport, entityId: string, slot: string, assetId: string = crypto.randomUUID(),
): ImportResult {
  return finish(assetId, textureKindForSlot(slot), file, target.loadTexture(file.data, file.name, entityId, slot, assetId));
}

/** An image that belongs to no entity. The scene must name it, or it is never shown. */
export function importTilesetImage(target: ImportTarget, file: FileToImport): ImportResult {
  const assetId = crypto.randomUUID();
  const result = finish(assetId, 'texture', file, target.restoreAsset(assetId, 'texture', file.data));
  if (result.success) target.setTilesetImage(assetId, file.data);
  return result;
}

export function importSound(target: Pick<ImportTarget, 'importAudio'>, file: FileToImport): ImportResult {
  const assetId = crypto.randomUUID();
  return finish(assetId, 'audio', file, target.importAudio(file.data, file.name, assetId));
}

export function importSky(target: Pick<ImportTarget, 'setCustomSkybox'>, file: FileToImport): ImportResult {
  const assetId = crypto.randomUUID();
  const result = target.setCustomSkybox(assetId, file.data);
  // The engine answers with the settings of the sky, which do not say that it has the file.
  if (result?.success !== false) assetPresent(assetId);
  return finish(assetId, 'skybox', file, result);
}

/** A sound that has been paid for. When the engine refuses it, it can be downloaded in the Assets panel. */
export function importGeneratedSound(target: Pick<ImportTarget, 'importAudio'>, file: FileToImport): ImportResult {
  const result = importSound(target, file);
  if (!result.success) keepForDownload({ name: file.name, kind: 'audio', data: file.data }, `the editor could not use it: ${result.error}`);
  return result;
}

/** For `attachGeneratedAudio`: the clip is stored as a generated file. */
export function generatedAudioSink(store: Pick<EditorState, 'importAudio' | 'setAudio'>): GeneratedAudioSink {
  return {
    importSound: (data, name) => importGeneratedSound(store, { data, name }),
    setAudio: (entityId, audio) => store.setAudio(entityId, audio),
  };
}
