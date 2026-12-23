/**
 * Periodic auto-save to IndexedDB with crash recovery support.
 *
 * Saves serialized scene state every 30 seconds using the existing
 * IndexedDB wrapper (forge-backup / crash-backups store).
 *
 * Key format: `forge:autosave:<projectId>` with a sibling timestamp key.
 */

import { saveToIndexedDB, loadFromIndexedDB, deleteFromIndexedDB } from './indexedDBFallback';

/** Shape of the data blob persisted to IndexedDB. */
export interface AutoSaveEntry {
  /** Serialized scene JSON from the engine. */
  sceneJson: string;
  /** Human-readable scene name. */
  sceneName: string;
  /** ISO-8601 timestamp of when the save was written. */
  savedAt: string;
  /** Project ID this auto-save belongs to. */
  projectId: string;
}

/** Default interval between auto-saves in milliseconds (30 s). */
export const AUTO_SAVE_INTERVAL_MS = 30_000;

/** Build the IndexedDB key for a given project. */
export function autoSaveKey(projectId: string): string {
  return `forge:autosave:${projectId}`;
}

/**
 * Persist a scene snapshot to IndexedDB.
 * Returns `true` on success, `false` on any failure.
 */
export async function saveAutoSaveEntry(entry: AutoSaveEntry): Promise<boolean> {
  const key = autoSaveKey(entry.projectId);
  const payload = JSON.stringify(entry);
  return saveToIndexedDB(key, payload);
}

/**
 * Load the most recent auto-save for a project.
 * Returns `null` if none exists or on error.
 */
export async function loadAutoSaveEntry(projectId: string): Promise<AutoSaveEntry | null> {
  const key = autoSaveKey(projectId);
  const raw = await loadFromIndexedDB(key);
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed !== null &&
      typeof parsed === 'object' &&
      'sceneJson' in parsed &&
      'sceneName' in parsed &&
      'savedAt' in parsed &&
      'projectId' in parsed
    ) {
      return parsed as AutoSaveEntry;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Delete the auto-save entry for a project.
 */
export async function deleteAutoSaveEntry(projectId: string): Promise<void> {
  const key = autoSaveKey(projectId);
  await deleteFromIndexedDB(key);
}

/** The editor state that decides whether a recovery copy is due. */
export interface AutoSaveState {
  projectId: string | null;
  sceneModified: boolean;
  autoSaveEnabled: boolean;
  engineMode: string;
}

/**
 * Whether the scene has edits to protect. Never during Play: the engine would
 * export the running game, with everything where the physics has left it.
 */
function isRecoveryCopyDue(state: AutoSaveState): state is AutoSaveState & { projectId: string } {
  return state.autoSaveEnabled && state.sceneModified && state.engineMode === 'edit' && Boolean(state.projectId);
}

/**
 * Keep an exported scene for crash recovery, if it has edits.
 *
 * Called for every export, with the state from BEFORE the export clears
 * `sceneModified`. Whoever asked for the export, clearing that flag means no later
 * tick will ask again, so this is the only chance to keep these edits.
 */
export function keepRecoveryCopy(sceneJson: string, sceneName: string, state: AutoSaveState): void {
  if (!isRecoveryCopyDue(state)) return;
  void saveAutoSaveEntry({ sceneJson, sceneName, savedAt: new Date().toISOString(), projectId: state.projectId });
}

/** Handle returned by `startAutoSave` for cleanup. */
export interface AutoSaveHandle {
  /** Stop the periodic auto-save timer. */
  stop: () => void;
}

/**
 * Ask for an export every `intervalMs` while the scene has edits. The export's own
 * handler writes the recovery copy (`keepRecoveryCopy`).
 *
 * @returns A handle with a `stop()` method to clear the timer.
 */
export function startAutoSave(
  getState: () => AutoSaveState,
  triggerExport: () => void,
  intervalMs = AUTO_SAVE_INTERVAL_MS,
): AutoSaveHandle {
  const timerId = setInterval(() => {
    if (isRecoveryCopyDue(getState())) triggerExport();
  }, intervalMs);
  return { stop: () => clearInterval(timerId) };
}
