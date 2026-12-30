'use client';

import { useEffect, useState, useCallback } from 'react';
import { AlertTriangle, Loader2, RefreshCw, X } from 'lucide-react';
import { useDialogA11y } from '@/hooks/useDialogA11y';
import { useEditorStore } from '@/stores/editorStore';
import { isSetEditedSinceOpen, planFileSet, type SetChoice } from '@/lib/scenes/projectSet';
import { hasOtherBrief, takeBriefFromFile } from '@/lib/game-creation/briefSceneData';
import { useProjectSetChoiceStore } from '@/stores/projectSetChoiceStore';
import { getWasmModule } from '@/hooks/useEngine';
import { sceneDispatchFailureMessage } from '@/lib/scenes/engineDispatchThrew';
import { describeSceneLoadRefusal, showSceneLoadRefusal } from '@/lib/scenes/sceneLoadRefusal';
import { cloudSession, keepRecoveryCopyHere } from '@/lib/projects/cloudScenes';
import { showError, showPersistentInfo } from '@/lib/toast';
import {
  loadAutoSaveEntry,
  deleteAutoSaveEntry,
  holdRecoveryCopy,
  type AutoSaveEntry,
} from '@/lib/storage/autoSave';

/** How old (in ms) an auto-save entry can be before we consider it stale. */
const STALE_THRESHOLD_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Keep a copy apart that is based on an older version of the project, and delete it where it was.
 * @returns `false` when that is not possible, so that the person has to decide about it.
 */
function keepApart(entry: AutoSaveEntry): boolean {
  try {
    const kept = keepRecoveryCopyHere(entry.projectId, entry);
    if (kept === 'unreadable') return false;
    void deleteAutoSaveEntry(entry.projectId);
    if (kept === 'kept') {
      showPersistentInfo(
        'The project was saved somewhere else after your last changes here. They are kept in this browser: '
        + 'see "Only in this browser" in the Scene Browser, and the offers in the UI Builder and the Dialogue Editor.',
        { id: 'recovery-kept' },
      );
    }
    return true;
  } catch (error) {
    console.error('[Scenes] The recovery copy could not be kept apart:', error);
    return false;
  }
}

/**
 * On mount, checks IndexedDB for a stale auto-save belonging to the current
 * project. If one is found that is newer than the last cloud save, shows a
 * recovery prompt offering to reload the scene from the backup.
 */
export function AutoSaveRecovery() {
  const projectId = useEditorStore((s) => s.projectId);
  const lastCloudSave = useEditorStore((s) => s.lastCloudSave);
  const scenes = useEditorStore((s) => s.scenes);
  const activeSceneId = useEditorStore((s) => s.activeSceneId);
  const loadScene = useEditorStore((s) => s.loadScene);
  const sceneLoadRefusal = useEditorStore((s) => s.sceneLoadRefusal);
  const setSceneName = useEditorStore((s) => s.setSceneName);

  const [entry, setEntry] = useState<AutoSaveEntry | null>(null);
  const [dismissed, setDismissed] = useState(false);
  // The project has one brief, so another one cannot be kept apart like a scene. It is asked about first.
  const [isAboutBrief, setIsAboutBrief] = useState(false);

  // Track whether the WASM engine is ready to accept commands (PF-587).
  // Initialise from the current module state; poll only when the dialog is
  // visible and the engine is not yet initialised.
  const [engineReady, setEngineReady] = useState(() => getWasmModule() !== null);

  // Only start the poll when we have an entry to show and the engine is not yet ready.
  // This avoids an unnecessary interval when the dialog is hidden.
  useEffect(() => {
    if (engineReady || !entry) return;
    const poll = setInterval(() => {
      if (getWasmModule() !== null) {
        setEngineReady(true);
      }
    }, 200);
    return () => clearInterval(poll);
  }, [engineReady, entry]);

  useEffect(() => {
    if (!projectId) return;

    let cancelled = false;

    void loadAutoSaveEntry(projectId).then((loaded) => {
      if (cancelled || !loaded) return;

      const savedAt = new Date(loaded.savedAt).getTime();
      const now = Date.now();

      // Discard entries older than 24 h
      if (now - savedAt > STALE_THRESHOLD_MS) {
        void deleteAutoSaveEntry(projectId);
        return;
      }

      // The copy is based on an older version than the cloud's, whichever of the two is later.
      const session = cloudSession(projectId);
      const isLaterThanCloud = !lastCloudSave || savedAt > new Date(lastCloudSave).getTime();
      // By another tab, which had an older version of the project open when it kept the copy.
      const isOfOldTab = session !== null && loaded.basedOn !== undefined && loaded.basedOn !== session.revision && isLaterThanCloud;
      if (session?.savedElsewhere || isOfOldTab) {
        const isOther = hasOtherBrief(loaded.sceneJson);
        if (!isOther && keepApart({ ...loaded, projectId })) return;
        setIsAboutBrief(isOther);
        // Never deleted unseen: the person decides about it below.
        setEntry(loaded);
        return;
      }

      // Only offer recovery if the auto-save is newer than the last cloud save
      if (lastCloudSave) {
        const cloudSaveTime = new Date(lastCloudSave).getTime();
        if (savedAt <= cloudSaveTime) {
          void deleteAutoSaveEntry(projectId);
          return;
        }
      }

      setEntry(loaded);
    });

    return () => {
      cancelled = true;
    };
  }, [projectId, lastCloudSave]);

  // Until the person answers, the stored copy may be the only one of their work.
  useEffect(() => (entry ? holdRecoveryCopy() : undefined), [entry]);

  /** The author has decided about the brief. The rest of the copy is kept apart, or offered if that is not possible. */
  const goOnAfterBrief = useCallback((copy: AutoSaveEntry) => {
    setIsAboutBrief(false);
    if (keepApart(copy)) setEntry(null);
  }, []);

  const handleRecover = useCallback(async () => {
    if (!entry) return;
    if (isAboutBrief) {
      if (takeBriefFromFile(entry.sceneJson)) goOnAfterBrief(entry);
      return;
    }
    // Guard: do not dispatch load_scene before the engine is initialised.
    // If we delete the auto-save entry before the engine is ready the backup is
    // permanently lost even though the scene was never loaded (PF-587).
    if (!engineReady) return;

    // `loadScene` returns false when the engine rejects the scene or its
    // embedded prefab metadata is invalid — WITHOUT ever dispatching the load.
    // Deleting the backup on that path would permanently lose the very work
    // this banner exists to protect (PF-587), so surface the failure and keep
    // both the auto-save entry and the banner so the user can try again.
    //
    // `rejectionStrandsEditor: false`: the scene the engine already holds is
    // untouched when the restore is rejected, so this must not raise the
    // save-locking `sceneLoadError` banner over a working editor — the toast
    // below is the whole report and the current scene stays savable (#10056).
    //
    // The copy is this project as it was later, so its menus, HUDs and dialogue replace the
    // ones that were opened. If the author has edited those since, they decide (#10571).
    let projectSet: SetChoice | 'own' = 'own';
    const plan = isSetEditedSinceOpen() ? planFileSet(entry.sceneJson, 'both', { scenes, activeSceneId }, 'recovery') : null;
    if (plan?.differs) {
      const choice = await useProjectSetChoiceStore.getState().ask({ source: 'recovery', ...plan });
      if (choice === null) return;
      projectSet = choice;
    }
    let accepted: boolean;
    try {
      accepted = loadScene(entry.sceneJson, { rejectionStrandsEditor: false, projectSet, isRecoveryCopy: true });
    } catch (error) {
      // A THROWN dispatch is re-raised after `loadScene` has locked saving
      // (#10079, #10202): the restore may have half-applied over the current
      // scene, so "try again" would be the wrong advice and the backup is now
      // the only trustworthy copy — keep the entry AND the banner. The helper
      // narrows the reload-and-locked sentence to the engine throw; a plain
      // error is reported as what it is. Without this catch the throw escaped
      // the click handler as an uncaught error.
      showError(sceneDispatchFailureMessage('The saved scene could not be restored', error));
      return;
    }
    if (accepted === false) {
      // No `sceneLoadError` was set (`rejectionStrandsEditor: false`), so the
      // cause comes from `sceneLoadRefusal()`: it names the field the engine
      // refused, already bounded, instead of guessing.
      const refusal = sceneLoadRefusal();
      showSceneLoadRefusal(
        `The saved scene could not be restored. ${describeSceneLoadRefusal(refusal)} Your backup is kept, and the current scene is unchanged.`,
        refusal,
      );
      return;
    }
    setSceneName(entry.sceneName);

    // Only delete the auto-save entry after successfully dispatching the load.
    void deleteAutoSaveEntry(entry.projectId);
    setEntry(null);
  }, [entry, isAboutBrief, goOnAfterBrief, engineReady, loadScene, sceneLoadRefusal, setSceneName, scenes, activeSceneId]);

  const handleDismiss = useCallback(() => {
    if (entry && isAboutBrief) {
      goOnAfterBrief(entry);
      return;
    }
    if (entry) {
      void deleteAutoSaveEntry(entry.projectId);
    }
    setDismissed(true);
    setEntry(null);
  }, [entry, isAboutBrief, goOnAfterBrief]);

  // Hook must be called unconditionally (React rules), but only activates when dialog renders
  const dialogRef = useDialogA11y(handleDismiss);

  if (!entry || dismissed) return null;

  const timeAgo = formatTimeAgo(entry.savedAt);

  return (
    <div ref={dialogRef} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" role="dialog" aria-modal="true" aria-labelledby="autosave-recovery-title">
      <div className="mx-4 w-full max-w-md rounded-lg bg-zinc-800 p-6 shadow-xl">
        <div className="mb-4 flex items-start justify-between">
          <div className="flex items-center gap-3">
            <AlertTriangle className="h-6 w-6 shrink-0 text-amber-400" />
            <h2 id="autosave-recovery-title" className="text-lg font-semibold text-white">
              {isAboutBrief ? 'Unsaved game brief recovered' : 'Unsaved work recovered'}
            </h2>
          </div>
          <button
            onClick={handleDismiss}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-700 hover:text-white"
            aria-label="Dismiss recovery"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {isAboutBrief ? (
          <>
            <p className="mb-2 text-sm text-zinc-300">
              The project was saved somewhere else after your last changes here. This browser has
              another game brief than the project, from {timeAgo}.
            </p>
            <p className="mb-5 text-xs text-zinc-400">
              Restore puts it in place of the project&apos;s, and Undo in the Game Brief panel brings that one back.
              Discard deletes it. Your scene, menus and conversations stay in this browser either way.
            </p>
          </>
        ) : (
          <>
            <p className="mb-2 text-sm text-zinc-300">
              An auto-save of <span className="font-medium text-white">{entry.sceneName}</span> was
              found from {timeAgo}.
            </p>
            <p className="mb-5 text-xs text-zinc-400">
              This may contain work that was not saved to the cloud before the browser
              was closed or crashed.
            </p>
          </>
        )}

        <div className="flex gap-3">
          <button
            onClick={handleRecover}
            disabled={!engineReady}
            aria-disabled={!engineReady}
            title={engineReady ? undefined : 'Waiting for engine to load\u2026'}
            className="flex flex-1 items-center justify-center gap-2 rounded bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {engineReady ? (
              <RefreshCw className="h-4 w-4" />
            ) : (
              <Loader2 className="h-4 w-4 animate-spin" />
            )}
            {engineReady ? 'Restore' : 'Loading engine\u2026'}
          </button>
          <button
            onClick={handleDismiss}
            className="flex flex-1 items-center justify-center rounded bg-zinc-700 px-4 py-2 text-sm font-medium text-zinc-200 transition-colors hover:bg-zinc-600"
          >
            Discard
          </button>
        </div>
      </div>
    </div>
  );
}

/** Format an ISO timestamp as a human-readable relative time string. */
function formatTimeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return 'a few seconds ago';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours} hour${hours === 1 ? '' : 's'} ago`;
}
