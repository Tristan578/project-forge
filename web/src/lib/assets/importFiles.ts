/**
 * The way into a project for its files (#10565). Each function gives the file to the engine
 * under an id made here, and stores it with the project if files are stored on this server.
 *
 * Every sound comes this way: picked, dropped, generated or sent by the chat (#10828).
 * `importFiles.gate.test.ts` fails when another module sends one to the engine itself: it
 * would be silent after a reload. Generated models and images do not come this way yet.
 */

import type { ProjectAssetKind } from '@/lib/config/projectAssets';
import type { EditorState } from '@/stores/editorStore';
import type { AssetCommandResult } from '@/stores/slices/assetSlice';
import type { GeneratedAudioSink } from '@/lib/generate/attachGeneratedAudio';
import { keepFile, keepForDownload } from './projectAssets';
import { textureKindForSlot } from './textureKinds';

/** The store, or what a chat tool or a test has in its place. */
export type ImportTarget = Pick<EditorState, 'importGltf' | 'loadTexture' | 'importAudio'>;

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

export function importTexture(target: ImportTarget, file: FileToImport, entityId: string, slot: string): ImportResult {
  const assetId = crypto.randomUUID();
  return finish(assetId, textureKindForSlot(slot), file, target.loadTexture(file.data, file.name, entityId, slot, assetId));
}

export function importSound(target: Pick<ImportTarget, 'importAudio'>, file: FileToImport): ImportResult {
  const assetId = crypto.randomUUID();
  return finish(assetId, 'audio', file, target.importAudio(file.data, file.name, assetId));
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
