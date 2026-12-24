/**
 * Keeping the files of a project: storing what is imported, and putting it back when the
 * project is opened (#10565). Spec: `specs/2026-12-22-project-assets.md`.
 *
 * A scene names its files by id only. The id is made here, before the import, so that the
 * scene, the engine and the stored file agree on it. An import never waits for its upload.
 */

import { create } from 'zustand';
import {
  decodeBase64ToArrayBuffer, forgetImportedAudioAsset, registerImportedAudioAsset, syncEntitiesUsingAudioAsset,
} from '@/lib/audio/entityAudioGraph';
import { audioManager } from '@/lib/audio/audioManager';
import type { ProjectAssetKind } from '@/lib/config/projectAssets';
import { boundDisplayName, textureMimeTypeForFile } from '@/lib/engine/textureFormatGuard';
import { showInfo, showPersistentError } from '@/lib/toast';
import { useEditorStore, type EditorState } from '@/stores/editorStore';
import { textureKindForId } from './textureKinds';

const PARALLEL_TRANSFERS = 4;
/** A larger file is several times its size in memory while the engine takes it. */
const ONE_AT_A_TIME_BYTES = 10 * 1024 * 1024;
const BUSY_WAIT_MS = 2_000;
/** Together a little less than an upload may take before it expires. */
const BUSY_TRIES = 60;

export const NOT_KEPT_NOTICE = 'Files you import here will not survive a reload.';

export interface FailedFile {
  name: string;
  reason: string;
}

/** A file that is only in this tab. */
export interface FailedUpload extends FailedFile {
  /** Null where there is no project. */
  projectId: string | null;
  /** False when the engine refused it: nothing would use it if it were stored. */
  canRetry: boolean;
}

interface ProjectAssetsState {
  projectId: string | null;
  /** Whether this server stores files. `unknown` until it has said so. */
  storage: 'unknown' | 'on' | 'off';
  /** Until then, any file may be stored. An upload can end before. */
  listRead: boolean;
  /** The project's list could not be read, so nothing is known about its files. */
  listFailed: boolean;
  /** Ids that the server has. */
  stored: ReadonlySet<string>;
  /** Ids whose bytes the engine has in this tab. */
  present: ReadonlySet<string>;
  /** Uploads in progress, by `uploadKey`: they can be of a project that was open before. */
  uploading: ReadonlySet<string>;
  /** By `uploadKey` too. */
  failedUploads: Readonly<Record<string, FailedUpload>>;
  /** Files being put back, or null when that is done. */
  restoring: { done: number; total: number } | null;
  failedRestores: Readonly<Record<string, FailedFile>>;
  /** Models that the engine has and cannot show. Loading the same file again changes nothing. */
  unusable: Readonly<Record<string, FailedFile>>;
  /** How much of the plan this person's files take, over all projects. Null until it is known. */
  usage: { usedBytes: number; limitBytes: number } | null;
}

const CLOSED: ProjectAssetsState = {
  projectId: null, storage: 'off', listRead: false, listFailed: false, stored: new Set(), present: new Set(),
  uploading: new Set(), failedUploads: {}, restoring: null, failedRestores: {}, unusable: {}, usage: null,
};

export const useProjectAssets = create<ProjectAssetsState>(() => CLOSED);
const get = useProjectAssets.getState;
const set = useProjectAssets.setState;

/** Changes when another project is opened. Work begun for an earlier one must not touch the state. */
let session = 0;
let engineHasScene = false;
let started = false;
let noticeShown = false;
/** A file to store. */
export interface KeptFile {
  name: string;
  kind: ProjectAssetKind;
  /** Base64, alone or as a data URL. */
  data: string;
}
/**
 * What is not stored yet, so that a failed upload can be tried again. This and the lists of
 * uploads outlive the project: the file may have been paid for, and is nowhere else.
 */
const files = new Map<string, KeptFile & { projectId: string | null; assetId: string }>();
/** A remix has the ids of its original, so the id alone could be a file of another project. */
export const uploadKey = (projectId: string | null, assetId: string) => `${projectId ?? ''}/${assetId}`;
const uploads = new Set<Promise<void>>();
/** In which session the engine was given each file. Its answers have only the id. */
const givenIn = new Map<string, number>();
/** Files that a save has already said are not stored. */
const toldNotStored = new Set<string>();

const plus = (ids: ReadonlySet<string>, id: string) => new Set(ids).add(id);
const minus = (ids: ReadonlySet<string>, id: string) => new Set([...ids].filter((other) => other !== id));
function without<T>(record: Readonly<Record<string, T>>, id: string): Record<string, T> {
  const { [id]: _, ...rest } = record;
  return rest;
}

/** Another scene of the project, or a recovery copy, can still need the file. */
export const STILL_STORED_NOTICE =
  'Removed from the Assets list. The file is still stored with your project, and counts towards your storage until you delete the project.';

/** Say once in this tab that files are not kept here. */
export function noticeFilesAreNotKept(): void {
  if (noticeShown) return;
  noticeShown = true;
  try {
    showInfo(NOT_KEPT_NOTICE);
  } catch (error) {
    // An import must not fail because its notice did.
    console.error('[assets] could not show a notice', error);
  }
}

// --- Opening a project -------------------------------------------------------

/** @param projectId Null where there is no project, as on `/dev`. */
export function openProjectAssets(projectId: string | null): void {
  if (projectId === get().projectId && session > 0) return;
  forgetSounds();
  session += 1;
  started = false;
  toldNotStored.clear();
  const { uploading, failedUploads } = get();
  set({ ...CLOSED, uploading, failedUploads, projectId, storage: projectId ? 'unknown' : 'off' });
  if (engineHasScene) startRestore();
}

/** The engine has opened a scene: from now on it can take files. */
export function projectSceneLoaded(): void {
  engineHasScene = true;
  // The list of the scene's files comes with no event of its own.
  useEditorStore.getState().requestAssetList();
  if (started) void fillTilesetImages();
  else startRestore();
}

/** The editor is gone, and with it the way to the engine. */
export function closeProjectAssets(): void {
  forgetSounds();
  session += 1;
  engineHasScene = false;
  const { uploading, failedUploads } = get();
  set({ ...CLOSED, uploading, failedUploads });
}

/**
 * The engine drops the files of a project when it opens a scene of another. The browser has
 * the sounds, and a remix that lacks one would play that of its original.
 */
function forgetSounds(): void {
  // Without a project, this can be the first save of what is open.
  if (get().projectId) get().present.forEach(forgetImportedAudioAsset);
}

function startRestore(): void {
  if (started || !get().projectId) return;
  started = true;
  void restoreFiles();
}

interface ListedFile { assetId: string; kind: ProjectAssetKind; name: string; byteSize: number; url: string }

/** @returns The project's files; null when this server does not store any. */
async function fetchList(projectId: string): Promise<ListedFile[] | null> {
  const response = await fetch(`/api/projects/${projectId}/assets`);
  if (response.ok) {
    const { assets, storage } = (await response.json()) as { assets: ListedFile[]; storage?: ProjectAssetsState['usage'] };
    if (storage) set({ usage: storage });
    return assets;
  }
  if ((await errorOf(response)).code === 'ASSET_STORAGE_UNAVAILABLE') return null;
  throw new Error(`The list of files answered ${response.status}`);
}

interface ErrorBody { code?: string; error?: string; details?: ProjectAssetsState['usage'] }
async function errorOf(response: Response): Promise<ErrorBody> {
  return (await response.json().catch(() => ({}))) as ErrorBody;
}

/** Read the project's list, and give the engine every file that it does not have yet. */
export async function restoreFiles(): Promise<void> {
  const mine = session;
  const { projectId } = get();
  if (!projectId || get().restoring) return;
  set({ restoring: { done: 0, total: 0 }, listFailed: false, failedRestores: {} });
  let list: ListedFile[] | null;
  try {
    list = await fetchList(projectId);
  } catch (error) {
    console.error('[assets] could not read the list of files', error);
    if (mine === session) set({ restoring: null, listFailed: true });
    return;
  }
  if (mine !== session) return;
  if (!list) {
    set({ restoring: null, storage: 'off' });
    return;
  }
  const waiting = list.filter((file) => !get().present.has(file.assetId));
  set((state) => ({
    storage: 'on',
    listRead: true,
    stored: new Set([...state.stored, ...list.map((file) => file.assetId)]),
    restoring: { done: 0, total: waiting.length },
  }));

  const work = async (queue: ListedFile[]) => {
    while (queue.length > 0 && mine === session) {
      // The open scene's files first. Its list can arrive while this runs.
      const used = new Set(sceneFiles(useEditorStore.getState()).map(({ id }) => id));
      const next = Math.max(0, queue.findIndex((file) => used.has(file.assetId)));
      const [file] = queue.splice(next, 1);
      const reason = await restoreFile(projectId, file, mine);
      if (mine !== session) return;
      if (reason) restoreFailed(file.assetId, reason, file.name);
      set(({ restoring }) => ({ restoring: restoring && { ...restoring, done: restoring.done + 1 } }));
    }
  };
  const small = waiting.filter((file) => file.byteSize <= ONE_AT_A_TIME_BYTES);
  const large = waiting.filter((file) => file.byteSize > ONE_AT_A_TIME_BYTES);
  await Promise.all(Array.from({ length: PARALLEL_TRANSFERS }, () => work(small)));
  await work(large);
  if (mine === session) {
    set({ restoring: null });
    void fillTilesetImages();
  }
}

/**
 * The tileset panel draws tiles from the image itself, which the engine does not give
 * back. Files are restored once for a project, so another scene of it can name one that
 * was not kept for the panel.
 */
async function fillTilesetImages(): Promise<void> {
  const mine = session;
  const { projectId, stored, restoring } = get();
  const { tilesets, tilesetImages } = useEditorStore.getState();
  const missing = new Set(Object.values(tilesets).map(({ assetId }) => assetId)
    .filter((id) => stored.has(id) && !Object.hasOwn(tilesetImages, id)));
  if (!projectId || restoring || missing.size === 0) return;
  try {
    for (const file of await fetchList(projectId) ?? []) {
      if (!missing.has(file.assetId)) continue;
      const data = await toDataUrl(await (await fetch(file.url)).blob());
      if (mine !== session) return;
      useEditorStore.getState().setTilesetImage(file.assetId, data);
    }
  } catch (error) {
    // The panel says that the image is not available. The game itself has it.
    console.error('[assets] could not load the image of a tileset', error);
  }
}

/** @returns Why it failed, or null when the engine has taken the file. */
async function restoreFile(projectId: string, file: ListedFile, mine: number): Promise<string | null> {
  try {
    let response = await fetch(file.url).catch(() => null);
    if (!response?.ok) {
      // The address lasts 15 minutes, and an expired one looks like a network failure.
      const fresh = (await fetchList(projectId))?.find((other) => other.assetId === file.assetId);
      if (!fresh) return 'it is no longer stored';
      response = await fetch(fresh.url);
      if (!response.ok) return `the storage answered ${response.status}`;
    }
    const blob = await response.blob();
    if (mine !== session) return null;
    givenIn.set(file.assetId, session);
    if (file.kind === 'audio') return await restoreSound(file, blob, mine);
    const data = await toDataUrl(blob);
    if (mine !== session) return null;
    const editor = useEditorStore.getState();
    const result = editor.restoreAsset(file.assetId, file.kind, data);
    if (!result.success) return result.error ?? 'the engine refused it';
    if (Object.values(editor.tilesets).some(({ assetId }) => assetId === file.assetId)) {
      editor.setTilesetImage(file.assetId, data);
    }
    return null;
  } catch (error) {
    console.error(`[assets] could not load "${file.name}"`, error);
    return 'it could not be downloaded';
  }
}

/** Sounds are played by the browser, not by the engine. */
async function restoreSound(file: Pick<ListedFile, 'assetId' | 'name'>, blob: Blob, mine: number): Promise<string | null> {
  try {
    await audioManager.loadBuffer(file.assetId, await blob.arrayBuffer());
  } catch {
    return 'the browser cannot play it';
  }
  if (mine !== session) {
    // Another project was opened while this was decoded. It may have the same file by now.
    if (!get().present.has(file.assetId)) forgetImportedAudioAsset(file.assetId);
    return null;
  }
  // Scenes from before sounds had ids of their own name them by file name.
  registerImportedAudioAsset(file.assetId, file.name);
  syncEntitiesUsingAudioAsset(file.assetId, useEditorStore.getState().entityAudio);
  assetPresent(file.assetId);
  return null;
}

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read'));
    reader.readAsDataURL(blob);
  });
}

// --- What the engine reports -------------------------------------------------

/** The engine has the bytes of this file, from an import or put back. */
export function assetPresent(assetId: string): void {
  if (isOfAnotherProject(assetId)) return;
  set((state) => ({
    present: plus(state.present, assetId),
    failedRestores: without(state.failedRestores, assetId), unusable: without(state.unusable, assetId),
  }));
}

/** An answer about a file of the project that was open before. A remix has the same ids. */
const isOfAnotherProject = (assetId: string) => (givenIn.get(assetId) ?? session) !== session;

/** The engine has the bytes of this model, and found out later that it cannot show it. */
export function modelUnusable(assetId: string, reason: string, name: string): void {
  if (isOfAnotherProject(assetId)) return;
  set((state) => ({ unusable: { ...state.unusable, [assetId]: { name, reason } } }));
}

/** The person has deleted the file from the scene. Nothing is left to try again. */
export function forgetAsset(assetId: string): void {
  forgetUpload(uploadKey(get().projectId, assetId));
  set((state) => ({
    failedRestores: without(state.failedRestores, assetId),
    unusable: without(state.unusable, assetId),
  }));
}

/** Do not try to store this file any more. It is gone when the tab closes. */
export function forgetUpload(key: string): void {
  files.delete(key);
  set((state) => ({ failedUploads: without(state.failedUploads, key) }));
}

export function restoreFailed(assetId: string, reason: string, name?: string): void {
  if (isOfAnotherProject(assetId)) return;
  const shown = name ?? sceneFiles(useEditorStore.getState()).find(({ id }) => id === assetId)?.name ?? assetId;
  set((state) => ({ failedRestores: { ...state.failedRestores, [assetId]: { name: shown, reason } } }));
}

// --- Storing -----------------------------------------------------------------

/** Store a file that the engine has under this id, or say that it will not be kept. */
export function keepFile(assetId: string, file: KeptFile): void {
  const { storage, projectId } = get();
  if (storage === 'off' || !projectId) {
    noticeFilesAreNotKept();
    return;
  }
  const key = uploadKey(projectId, assetId);
  files.set(key, { ...file, projectId, assetId });
  upload(key);
}

/** Keep a file that the engine refused, so that it can be downloaded: it has been paid for. */
export function keepForDownload(file: KeptFile, reason: string): void {
  const { projectId } = get();
  const assetId = crypto.randomUUID();
  const key = uploadKey(projectId, assetId);
  files.set(key, { ...file, projectId, assetId });
  set((state) => ({ failedUploads: { ...state.failedUploads, [key]: { name: file.name, reason, projectId, canRetry: false } } }));
}

/** A file that the open scene uses. */
export interface SceneFile {
  id: string;
  name: string;
  kind: ProjectAssetKind;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Ids from before files were stored cannot be given to the engine again. */
export const hasStorableId = (assetId: string) => UUID.test(assetId);

/**
 * The files that a scene uses. The engine's list has no images that belong to no entity,
 * so tilesets and the sky are added. Their ids were not UUIDs before files were stored;
 * such a file cannot come back under its id, and the tileset panel says so.
 */
export function sceneFiles(
  { assetRegistry, tilesets, environment }: Pick<EditorState, 'assetRegistry' | 'tilesets' | 'environment'>,
): SceneFile[] {
  const found = new Map<string, SceneFile>(Object.values(assetRegistry).map(({ id, name, kind }) => [id, {
    id, name, kind: kind === 'gltf_model' ? 'model' : kind === 'audio' ? 'audio' : textureKindForId(id),
  }]));
  for (const { assetId, name } of Object.values(tilesets)) {
    if (UUID.test(assetId) && !found.has(assetId)) found.set(assetId, { id: assetId, name: name ?? 'Tileset', kind: 'texture' });
  }
  const sky = environment.skyboxAssetId;
  if (sky && UUID.test(sky)) found.set(sky, { id: sky, name: 'Sky image', kind: 'skybox' });
  return [...found.values()];
}

/** Give a file that the scene uses but the project does not have, under the id it had. */
export async function importAgain({ id, name, kind }: SceneFile, file: File): Promise<void> {
  const isImage = kind !== 'model' && kind !== 'audio';
  const typed = isImage ? new File([file], file.name, { type: textureMimeTypeForFile(file.type, file.name) }) : file;
  const mine = session;
  let reason: string | null = null;
  let data = '';
  try {
    data = await toDataUrl(typed);
    // Another project may have been opened while it was read.
    if (mine !== session) return;
    givenIn.set(id, session);
    if (kind === 'audio') reason = await restoreSound({ assetId: id, name }, file, mine);
    else {
      const editor = useEditorStore.getState();
      const result = editor.restoreAsset(id, kind, data);
      if (!result.success) reason = result.error ?? 'the engine refused it';
      else if (Object.values(editor.tilesets).some(({ assetId }) => assetId === id)) editor.setTilesetImage(id, data);
    }
  } catch {
    reason = 'the file could not be read';
  }
  if (mine !== session) return;
  if (reason) showPersistentError(`Couldn't import "${boundDisplayName(file.name)}": ${reason}`, { id: `import-again:${id}` });
  else keepFile(id, { name: file.name, kind, data });
}

const decodedLength = (data: string) => Math.floor(data.slice(data.indexOf(',') + 1).replace(/=+$/, '').length * 0.75);

/** Save a file that could not be stored to the person's computer. */
export function downloadUnstoredFile(key: string): void {
  const held = files.get(key);
  const bytes = held && decodeBase64ToArrayBuffer(held.data);
  if (!held || !bytes) return;
  const url = URL.createObjectURL(new Blob([bytes]));
  const link = document.createElement('a');
  link.href = url;
  // A generated file is named after its prompt, without an ending.
  link.download = /\.[a-z0-9]{2,5}$/i.test(held.name) ? held.name : `${held.name}${endingOf(new Uint8Array(bytes))}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function endingOf(bytes: Uint8Array): string {
  const start = String.fromCharCode(...bytes.subarray(0, 12));
  const endings: [string, string][] = [
    ['\x89PNG', '.png'], ['\xff\xd8', '.jpg'], ['glTF', '.glb'], ['{', '.gltf'], ['RIFF', '.wav'], ['OggS', '.ogg'], ['fLaC', '.flac'],
  ];
  return endings.find(([signature]) => start.startsWith(signature))?.[1] ?? '.mp3';
}

/** @param keys As in `failedUploads`. */
export function retryUploads(keys: string[]): void {
  for (const key of keys) upload(key);
}

function upload(key: string): void {
  const held = files.get(key);
  if (!held?.projectId || get().uploading.has(key)) return;
  const { projectId, assetId } = held;
  set((state) => ({
    uploading: plus(state.uploading, key), failedUploads: without(state.failedUploads, key),
  }));
  const done = turn(() => sendFile(projectId, assetId, held)).then(
    (kept) => {
      // Deleted from the scene in the meantime.
      if (kept && !files.has(key)) showInfo(STILL_STORED_NOTICE);
      // It may have been imported again meanwhile.
      if (files.get(key) === held) files.delete(key);
      if (!kept) noticeFilesAreNotKept();
      set((state) => ({
        uploading: minus(state.uploading, key),
        usage: kept && state.usage
          ? { ...state.usage, usedBytes: state.usage.usedBytes + decodedLength(held.data) } : state.usage,
      }));
      if (projectId !== get().projectId) return;
      set((state) => ({
        storage: kept ? 'on' : 'off',
        stored: kept ? plus(state.stored, assetId) : state.stored,
      }));
    },
    (error: unknown) => {
      if (!files.has(key)) {
        // Deleted from the scene in the meantime.
        set((state) => ({ uploading: minus(state.uploading, key) }));
        return;
      }
      const reason = error instanceof UploadError ? error.message : 'The upload was interrupted.';
      if (!(error instanceof UploadError)) console.error('[assets] upload failed', error);
      showPersistentError(
        `"${boundDisplayName(held.name)}" is not stored with your project: ${reason} It stays in this tab. You can retry or download it in the Assets panel.`,
        { id: `asset-upload:${key}` },
      );
      set((state) => ({
        uploading: minus(state.uploading, key),
        failedUploads: { ...state.failedUploads, [key]: { name: held.name, reason, projectId, canRetry: true } },
      }));
    },
  );
  uploads.add(done);
  void done.finally(() => uploads.delete(done));
}

/** Its message is written for the person. */
class UploadError extends Error {
}

let running = 0;
const queue: (() => void)[] = [];
/** Run at most a few at a time: a drop can hold hundreds of files. */
async function turn<T>(run: () => Promise<T>): Promise<T> {
  if (running >= PARALLEL_TRANSFERS) await new Promise<void>((resolve) => queue.push(resolve));
  else running += 1;
  try {
    return await run();
  } finally {
    const next = queue.shift();
    if (next) next();
    else running -= 1;
  }
}

/** The server looks at the bytes; this only has to be a type. */
const CONTENT_TYPES: Record<ProjectAssetKind, string> = {
  model: 'model/gltf-binary', texture: 'image/png', data_texture: 'image/png', audio: 'audio/mpeg', skybox: 'image/png',
};

/** @returns False when this server does not store files. */
async function sendFile(projectId: string, assetId: string, { name, kind, data }: KeptFile): Promise<boolean> {
  const bytes = decodeBase64ToArrayBuffer(data);
  if (!bytes) throw new UploadError('The file could not be read.');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const begin = await post(`/api/projects/${projectId}/assets`, {
    assetId, kind, name: name.slice(0, 255), contentType: CONTENT_TYPES[kind], byteSize: bytes.byteLength,
    sha256: Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join(''),
  });
  if (begin === 'off') return false;
  if (begin.status === 'stored') return true;
  const { uploadId, upload: target } = begin as { uploadId: string; upload: { url: string; headers: Record<string, string> } };
  const sent = await fetch(target.url, { method: 'PUT', headers: target.headers, body: bytes });
  // 412: these bytes are there already.
  if (!sent.ok && sent.status !== 412) throw new UploadError(`The storage answered ${sent.status}.`);
  return (await post(`/api/projects/${projectId}/assets/uploads/${uploadId}`, {})) !== 'off';
}

async function post(url: string, body: unknown, tries = BUSY_TRIES): Promise<Record<string, unknown> | 'off'> {
  const response = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  // The server checks two files of a person at a time, and takes so many requests a minute,
  // also those of another tab.
  if (response.status === 429 && tries > 1) {
    await new Promise((resolve) => { setTimeout(resolve, BUSY_WAIT_MS); });
    return post(url, body, tries - 1);
  }
  if (response.ok) return (await response.json()) as Record<string, unknown>;
  const { code, error, details } = await errorOf(response);
  if (code === 'ASSET_STORAGE_UNAVAILABLE') return 'off';
  if (code === 'STORAGE_LIMIT' && details) set({ usage: details });
  throw new UploadError(error ?? `The server answered ${response.status}.`);
}

// --- Saving ------------------------------------------------------------------

/** Resolves when no upload is in progress. */
export async function uploadsSettled(): Promise<void> {
  while (uploads.size > 0) await Promise.all(uploads);
}

/** The files of the open scene that would be missing after a reload, as far as is known. */
export function filesNotStored(): SceneFile[] {
  const { projectId, stored, storage, listRead, failedUploads } = get();
  const used = sceneFiles(useEditorStore.getState());
  if (storage !== 'off' && !listRead) return used.filter(({ id }) => Object.hasOwn(failedUploads, uploadKey(projectId, id)));
  return used.filter(({ id }) => !stored.has(id));
}

/** @returns Whether one of these files is new to the person. They are told of each once. */
export function shouldTellNotStored(missing: { id: string }[]): boolean {
  const isNew = missing.some(({ id }) => !toldNotStored.has(id));
  for (const { id } of missing) toldNotStored.add(id);
  return isNew;
}

/** Whether closing the tab now would lose a file that is meant to be stored. */
export function hasUnfinishedUploads(): boolean {
  return get().uploading.size > 0 || Object.keys(get().failedUploads).length > 0;
}

/** What to say after the scene was saved without these files. */
export function filesNotStoredMessage(missing: { name: string }[]): string {
  const names = missing.slice(0, 3).map(({ name }) => `"${boundDisplayName(name)}"`).join(', ');
  const more = missing.length > 3 ? ` and ${missing.length - 3} more` : '';
  return missing.length === 1
    ? `Your scene is saved, but one file is not: ${names}. It will be missing when you reopen it.`
    : `Your scene is saved, but ${missing.length} files are not: ${names}${more}. They will be missing when you reopen it.`;
}
