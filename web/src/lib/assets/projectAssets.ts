/**
 * Keeping the files of a project: storing what is imported, and putting it back when the
 * project is opened (#10565). Spec: `specs/2026-12-22-project-assets.md`.
 *
 * A scene names its files by id only. The id is made here, before the import, so that the
 * scene, the engine and the stored file agree on it. An import never waits for its upload.
 */

import { create } from 'zustand';
import type { ProjectAssetKind } from '@/lib/config/projectAssets';
import { textureMimeTypeForFile } from '@/lib/engine/textureFormatGuard';
import { boundDisplayName } from '@/lib/text/boundDisplayName';
import { showInfo, showPersistentError } from '@/lib/toast';
import { useEditorStore } from '@/stores/editorStore';
import type { AssetCommandResult } from '@/stores/slices/assetSlice';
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
  /** Uploads in progress, by id. */
  uploading: ReadonlySet<string>;
  failedUploads: Readonly<Record<string, FailedFile>>;
  /** Files being put back, or null when that is done. */
  restoring: { done: number; total: number } | null;
  failedRestores: Readonly<Record<string, FailedFile>>;
  /** Models that the engine has and cannot show. Loading the same file again changes nothing. */
  unusable: Readonly<Record<string, FailedFile>>;
}

const CLOSED: ProjectAssetsState = {
  projectId: null, storage: 'off', listRead: false, listFailed: false, stored: new Set(), present: new Set(),
  uploading: new Set(), failedUploads: {}, restoring: null, failedRestores: {}, unusable: {},
};

export const useProjectAssets = create<ProjectAssetsState>(() => CLOSED);
const get = useProjectAssets.getState;
const set = useProjectAssets.setState;

/** Changes when another project is opened. Work begun for an earlier one must not touch the state. */
let session = 0;
let engineHasScene = false;
let started = false;
let noticeShown = false;
/** What was imported in this tab, so that a failed upload can be tried again. */
const files = new Map<string, { file: File; kind: ProjectAssetKind }>();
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

export const STILL_STORED_NOTICE =
  'Removed from the Assets list, but the stored file could not be deleted. It counts towards your storage until you delete the project.';

/** Say once in this tab that files are not kept here. */
export function noticeFilesAreNotKept(): void {
  if (noticeShown) return;
  noticeShown = true;
  showInfo(NOT_KEPT_NOTICE);
}

// --- Opening a project -------------------------------------------------------

/** @param projectId Null where there is no project, as on `/dev`. */
export function openProjectAssets(projectId: string | null): void {
  if (projectId === get().projectId && session > 0) return;
  session += 1;
  started = false;
  files.clear();
  toldNotStored.clear();
  set({ ...CLOSED, projectId, storage: projectId ? 'unknown' : 'off' });
  if (engineHasScene) startRestore();
}

/** The engine has opened a scene: from now on it can take files. */
export function projectSceneLoaded(): void {
  engineHasScene = true;
  // The list of the scene's files comes with no event of its own.
  useEditorStore.getState().requestAssetList();
  startRestore();
}

/** The editor is gone, and with it the way to the engine. */
export function closeProjectAssets(): void {
  session += 1;
  engineHasScene = false;
  files.clear();
  set(CLOSED);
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
  if (response.ok) return ((await response.json()) as { assets: ListedFile[] }).assets;
  if ((await errorOf(response)).code === 'ASSET_STORAGE_UNAVAILABLE') return null;
  throw new Error(`The list of files answered ${response.status}`);
}

async function errorOf(response: Response): Promise<{ code?: string; error?: string }> {
  return (await response.json().catch(() => ({}))) as { code?: string; error?: string };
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
      const { assetRegistry } = useEditorStore.getState();
      const next = Math.max(0, queue.findIndex((file) => Object.hasOwn(assetRegistry, file.assetId)));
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
  if (mine === session) set({ restoring: null });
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
    const data = await toDataUrl(await response.blob());
    if (mine !== session) return null;
    givenIn.set(file.assetId, session);
    const result = useEditorStore.getState().restoreAsset(file.assetId, file.kind, data);
    return result.success ? null : result.error ?? 'the engine refused it';
  } catch (error) {
    console.error(`[assets] could not load "${file.name}"`, error);
    return 'it could not be downloaded';
  }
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
  files.delete(assetId);
  set((state) => ({
    failedUploads: without(state.failedUploads, assetId), failedRestores: without(state.failedRestores, assetId),
    unusable: without(state.unusable, assetId),
  }));
}

export function restoreFailed(assetId: string, reason: string, name?: string): void {
  if (isOfAnotherProject(assetId)) return;
  const shown = name ?? useEditorStore.getState().assetRegistry[assetId]?.name ?? assetId;
  set((state) => ({ failedRestores: { ...state.failedRestores, [assetId]: { name: shown, reason } } }));
}

// --- Importing ---------------------------------------------------------------

/**
 * Import a file, and store it with the project if files are stored here.
 *
 * @param send Gives the file to the engine under this id, or under one that the engine
 *   makes when there is none.
 */
export function importProjectFile(
  file: File, kind: ProjectAssetKind, send: (assetId: string | undefined) => AssetCommandResult | void,
): void {
  const assetId = get().storage === 'off' ? undefined : crypto.randomUUID();
  if (send(assetId)?.success === false) return;
  if (assetId) keep(assetId, file, kind);
  else noticeFilesAreNotKept();
}

/** Give a file that the scene uses but the project does not have, under the id it had. */
export async function importAgain(assetId: string, file: File): Promise<void> {
  const editor = useEditorStore.getState();
  const asset = editor.assetRegistry[assetId];
  if (!asset) return;
  const kind = asset.kind === 'gltf_model' ? 'model' : textureKindForId(assetId);
  const typed = kind === 'model' ? file : new File([file], file.name, { type: textureMimeTypeForFile(file.type, file.name) });
  let reason: string | undefined;
  try {
    const data = await toDataUrl(typed);
    if (asset.kind === 'audio') {
      editor.importAudio(data.split(',')[1] ?? '', asset.name, assetId);
      return;
    }
    givenIn.set(assetId, session);
    const result = editor.restoreAsset(assetId, kind, data);
    if (!result.success) reason = result.error ?? 'the engine refused it';
  } catch {
    reason = 'the file could not be read';
  }
  if (reason) showPersistentError(`Couldn't import "${boundDisplayName(file.name)}": ${reason}`, { id: `import-again:${assetId}` });
  else if (get().storage === 'off') noticeFilesAreNotKept();
  else keep(assetId, file, kind);
}

function keep(assetId: string, file: File, kind: ProjectAssetKind): void {
  files.set(assetId, { file, kind });
  upload(assetId);
}

export function retryUploads(): void {
  for (const assetId of Object.keys(get().failedUploads)) upload(assetId);
}

function upload(assetId: string): void {
  const { projectId, uploading } = get();
  const held = files.get(assetId);
  if (!projectId || !held || uploading.has(assetId)) return;
  const mine = session;
  set((state) => ({
    uploading: plus(state.uploading, assetId), failedUploads: without(state.failedUploads, assetId),
  }));
  const done = turn(() => sendFile(projectId, assetId, held)).then(
    (kept) => {
      if (mine !== session) return;
      if (!kept) noticeFilesAreNotKept();
      // Deleted from the scene in the meantime.
      else if (!files.delete(assetId)) void removeStoredFile(projectId, assetId).catch(() => showInfo(STILL_STORED_NOTICE));
      set((state) => ({
        uploading: minus(state.uploading, assetId),
        storage: kept ? 'on' : 'off',
        stored: kept ? plus(state.stored, assetId) : state.stored,
      }));
    },
    (error: unknown) => {
      if (mine === session && !files.has(assetId)) {
        // Deleted from the scene in the meantime.
        set((state) => ({ uploading: minus(state.uploading, assetId) }));
        return;
      }
      const reason = error instanceof UploadError ? error.message : 'The upload was interrupted.';
      if (!(error instanceof UploadError)) console.error('[assets] upload failed', error);
      showPersistentError(`"${boundDisplayName(held.file.name)}" is not stored with your project: ${reason}`, { id: `asset-upload:${assetId}` });
      if (mine !== session) return;
      set((state) => ({
        uploading: minus(state.uploading, assetId),
        failedUploads: { ...state.failedUploads, [assetId]: { name: held.file.name, reason } },
      }));
    },
  );
  uploads.add(done);
  void done.finally(() => uploads.delete(done));
}

/** Delete the project's stored copy of a file. @throws When the server did not. */
export async function removeStoredFile(projectId: string, assetId: string): Promise<void> {
  const response = await fetch(`/api/projects/${projectId}/assets/${assetId}`, { method: 'DELETE' });
  // 404: it is gone already.
  if (!response.ok && response.status !== 404) throw new Error(`The server answered ${response.status}.`);
  if (get().projectId === projectId) set((state) => ({ stored: minus(state.stored, assetId) }));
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

/** @returns False when this server does not store files. */
async function sendFile(projectId: string, assetId: string, { file, kind }: { file: File; kind: ProjectAssetKind }): Promise<boolean> {
  const bytes = await file.arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const contentType = kind === 'model'
    ? (/\.gltf$/i.test(file.name) ? 'model/gltf+json' : 'model/gltf-binary')
    : textureMimeTypeForFile(file.type, file.name);
  const begin = await post(`/api/projects/${projectId}/assets`, {
    assetId, kind, name: file.name.slice(0, 255), contentType, byteSize: bytes.byteLength,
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
  const { code, error } = await errorOf(response);
  if (code === 'ASSET_STORAGE_UNAVAILABLE') return 'off';
  throw new UploadError(error ?? `The server answered ${response.status}.`);
}

// --- Saving ------------------------------------------------------------------

/** Resolves when no upload is in progress. */
export async function uploadsSettled(): Promise<void> {
  while (uploads.size > 0) await Promise.all(uploads);
}

/** The files of the open scene that would be missing after a reload, as far as is known. */
export function filesNotStored(): { id: string; name: string }[] {
  const { stored, storage, listRead, failedUploads } = get();
  const used = Object.values(useEditorStore.getState().assetRegistry);
  if (storage !== 'off' && !listRead) return used.filter(({ id }) => Object.hasOwn(failedUploads, id));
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
