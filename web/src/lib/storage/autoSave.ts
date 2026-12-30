/**
 * Periodic auto-save to IndexedDB with crash recovery support.
 *
 * Keeps the scene two seconds after the last edit (`lib/scenes/sceneEdits.ts`), and at the
 * latest every 30 seconds while editing goes on, using the existing IndexedDB wrapper (forge-backup / crash-backups store).
 *
 * Key format: `forge:autosave:<projectId>` with a sibling timestamp key.
 */

import { sceneListTab } from '@/lib/scenes/sceneListTab';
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
  /** The save in the cloud that the project was based on in the tab that kept this (#10600). */
  basedOn?: number;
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
}

/**
 * Whether the scene has edits to protect. During Play and Pause too: the engine answers with
 * the scene from before Play, which can have edits of the last seconds before it.
 */
function isRecoveryCopyDue(state: AutoSaveState): state is AutoSaveState & { projectId: string } {
  return state.autoSaveEnabled && state.sceneModified && Boolean(state.projectId);
}

/**
 * A project that was only looked at must not replace its real recovery copy, or offer
 * one that holds nothing new.
 *
 * - `opening`: the project's scene is not in the engine yet. Nothing is kept.
 * - `settling`: it is. The next export shows the project as it was opened.
 * - `open`: every export that differs from that one is kept.
 */
let phase: 'opening' | 'settling' | 'open' = 'open';
/** The project as it was opened, until a copy is kept. */
let openedScene: string | null = null;
/** Set while the editor is offering a stored copy, which must not be replaced. */
let copyOffered = false;
/** Something else took the place of the project's scene, and no copy of it was kept yet. */
let isReplaced = false;
/** The time on the last copy that this tab kept. It tells it from one of another tab. */
let keptAt: string | null = null;

/** A project is about to be opened. */
export function recoveryProjectOpening(): void {
  phase = 'opening';
  openedScene = null;
  isReplaced = false;
}

/**
 * Something other than opening the project replaced its scene: a restored copy, an
 * imported file, a template, a checkpoint or a new scene. That is an unsaved change,
 * even when it happens before the project has settled and nothing in it is edited.
 */
export function recoverySceneReplaced(): void {
  phase = 'open';
  openedScene = null;
  isReplaced = true;
}

/** Another scene of the project was opened. It is stored already. */
export function recoverySceneSwitched(): void {
  phase = 'open';
  openedScene = null;
  isReplaced = false;
}

/** Whether an export is needed although nothing was edited. */
export function isRecoveryExportNeeded(): boolean {
  return phase === 'settling' || isReplaced;
}

/** The engine has applied a scene. */
export function recoverySceneLoaded(): void {
  if (phase === 'opening') phase = 'settling';
}

/** Whether the next export is the one that shows the project as it was opened. */
export function isRecoverySettling(): boolean {
  return phase === 'settling';
}

/**
 * Keep the stored copy as it is while the editor offers it.
 * @returns A function that ends the hold.
 */
export function holdRecoveryCopy(): () => void {
  copyOffered = true;
  return () => { copyOffered = false; };
}

/**
 * Keep an exported scene for crash recovery, if it has edits.
 *
 * Called for every export, with the state from BEFORE the export clears
 * `sceneModified`. Whoever asked for the export, clearing that flag means no later
 * tick will ask again, so this is the only chance to keep these edits.
 * @param editorDataEdited Whether the game UI or dialogue was edited since the scene was loaded, which
 *   is known even in the export that shows the project as it was opened.
 */
export function keepRecoveryCopy(sceneJson: string, sceneName: string, state: AutoSaveState, editorDataEdited: boolean): void {
  if (phase === 'opening') return;
  if (phase === 'settling') {
    phase = 'open';
    if (!editorDataEdited && !state.sceneModified) openedScene = sceneJson;
  }
  if (copyOffered) return;
  const due = { ...state, sceneModified: state.sceneModified || isReplaced };
  isReplaced = false;
  if (sceneJson === openedScene || !isRecoveryCopyDue(due)) return;
  // From here even going back to the opened scene is worth keeping: the stored copy is older.
  openedScene = null;
  const tab = sceneListTab(state.projectId);
  keptAt = new Date().toISOString();
  void saveAutoSaveEntry({
    sceneJson, sceneName, savedAt: keptAt, projectId: due.projectId,
    // Which version of the project it belongs to, when tabs have different ones.
    ...(tab ? { basedOn: tab.revision } : {}),
  });
}

/**
 * The project in the cloud holds all that this tab has. The copy that the tab kept has nothing to offer,
 * and a clock that runs ahead could make it look newer than the cloud (#10561). Its content cannot tell
 * whether it is that copy: the engine lists the same objects in another order once one was selected.
 * @param isEdited Whether there are edits since. Then a newer copy can be on its way.
 */
export async function dropRecoveryCopy(projectId: string, isEdited: () => boolean): Promise<void> {
  const entry = await loadAutoSaveEntry(projectId);
  if (entry && entry.savedAt === keptAt && !isEdited()) await deleteAutoSaveEntry(projectId);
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
