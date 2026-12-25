'use client';

import { useEffect, useRef, useCallback, useState } from 'react';
import { useEditorStore } from '@/stores/editorStore';
import { downloadSceneFile, openSceneFilePicker } from '@/lib/sceneFile';
import {
  filesNotStored, filesNotStoredMessage, noticeFilesAreNotKept, shouldTellNotStored, uploadsSettled, useProjectAssets,
} from '@/lib/assets/projectAssets';
import { replaceNewerSave, saveSceneToCloud } from '@/lib/projects/cloudSave';
import { keepSetForLater, planFileSet, rememberAddedSets, type SetChoice } from '@/lib/scenes/projectSet';
import { useProjectSetChoiceStore } from '@/stores/projectSetChoiceStore';
import { useMusicArrangementStore } from '@/lib/music/arrangementStore';
import { loadPrefabInstances, stagePrefabInstancesForExport } from '@/lib/prefabs/prefabStore';
import { noticeFileScripts, turnOffFileScripts } from '@/lib/scenes/fileScripts';
import { sceneDispatchFailureMessage } from '@/lib/scenes/engineDispatchThrew';
import { describeNewSceneRefusal } from '@/lib/scenes/newSceneRefusal';
import { describeSceneLoadRefusal, showSceneLoadRefusal } from '@/lib/scenes/sceneLoadRefusal';
import { isOpenSceneOnlyHere, type NewestSave } from '@/lib/projects/cloudScenes';
import { keepScenesHere } from '@/lib/scenes/scenesOnlyHere';
import type { SceneEntry } from '@/lib/scenes/sceneManager';
import { dismissToast, showError, showInfo, showPersistentError, showPersistentInfo } from '@/lib/toast';
import { commitPendingEdits } from '@/lib/workspace/commitPendingEdits';
import { hasScriptDrafts } from '@/stores/scriptDraftStore';
import { Save, FolderOpen, FilePlus, FileDown, Download, Cloud, CloudAlert, CloudOff, Loader2, Undo2, Redo2, Layers } from 'lucide-react';
import { ExportDialog } from './ExportDialog';
import { SaveConflictDialog } from './SaveConflictDialog';
import { SceneBrowser } from './SceneBrowser';
import { useConfirmDialog } from '@/hooks/useConfirmDialog';
import {
  SCENE_EXPORTED_EVENT,
  isSceneExportResponseFor,
  newSceneExportRequestId,
  type SceneExportedDetail,
} from '@/lib/engine/sceneExportWire';

// The prefab-instance registry (and its transitive definitions) is folded into
// `e.detail.json` upstream, at the single `SCENE_EXPORTED` choke point in
// `transformEvents.ts` — every consumer of that event, this toolbar's
// download/cloud-save included, now receives already-folded JSON. Folding was
// previously duplicated here, reading the LIVE registry at answer-time, which
// raced a concurrent scene load (scene.FR-1 N1 BUG-3): `handleSave` /
// `handleCloudSave` below stage the registry as it stood at REQUEST time
// instead, so the upstream fold reflects what was active when the save was
// asked for rather than whatever is active when the answer happens to land.

// The toast for a `loadScene`/`newScene` that THREW is `sceneDispatchFailureMessage`
// (`@/lib/scenes/engineDispatchThrew`): the store re-raises an engine throw as
// `EngineDispatchThrewError` after locking every save path (#10079, #10202),
// and that helper is where the lockout claim is narrowed to that class — a
// plain error (a storage write refused) set no lockout and is reported as the
// failure it is. Same sentence the Scene Browser's `switchScene` shows.

/** One message about cloud saves at a time. */
const CLOUD_SAVE_TOAST = 'cloud-save';
const FILES_NOT_STORED_TOAST = 'files-not-stored';
const STORING_FILES_LABEL = 'Scene saved. Storing files...';
const FILES_MISSING_LABEL = 'Scene saved, but not all of its files';

export function SceneToolbar() {
  const sceneName = useEditorStore((s) => s.sceneName);
  const sceneModified = useEditorStore((s) => s.sceneModified);
  const cloudModified = useEditorStore((s) => s.cloudModified);
  const saveScene = useEditorStore((s) => s.saveScene);
  const loadScene = useEditorStore((s) => s.loadScene);
  const newScene = useEditorStore((s) => s.newScene);
  const newSceneRefusal = useEditorStore((s) => s.newSceneRefusal);
  const sceneLoadRefusal = useEditorStore((s) => s.sceneLoadRefusal);
  const renameOpenScene = useEditorStore((s) => s.renameOpenScene);
  const engineMode = useEditorStore((s) => s.engineMode);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const canUndo = useEditorStore((s) => s.canUndo);
  const canRedo = useEditorStore((s) => s.canRedo);
  const undoDescription = useEditorStore((s) => s.undoDescription);
  const redoDescription = useEditorStore((s) => s.redoDescription);
  const projectId = useEditorStore((s) => s.projectId);
  const cloudSaveStatus = useEditorStore((s) => s.cloudSaveStatus);
  const saveToCloud = useEditorStore((s) => s.saveToCloud);
  const setCloudSaveStatus = useEditorStore((s) => s.setCloudSaveStatus);
  const setCloudModified = useEditorStore((s) => s.setCloudModified);
  const openSceneModified = useEditorStore((s) => s.openSceneModified);
  const setOpenSceneModified = useEditorStore((s) => s.setOpenSceneModified);
  const setLastCloudSave = useEditorStore((s) => s.setLastCloudSave);
  // Set while the engine is holding a scene it REJECTED rather than this
  // project's. `saveScene`/`saveToCloud` already refuse in that state, but a
  // silent refusal from a button press reads as a broken button — this is what
  // turns the store's data guard into an answer for the user (#10056).
  const sceneLoadError = useEditorStore((s) => s.sceneLoadError);
  const scenes = useEditorStore((s) => s.scenes);
  const activeSceneId = useEditorStore((s) => s.activeSceneId);

  const { confirm, ConfirmDialogPortal } = useConfirmDialog();
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState(sceneName);
  const [showExportDialog, setShowExportDialog] = useState(false);
  const [showSceneBrowser, setShowSceneBrowser] = useState(false);
  const [conflict, setConflict] = useState<{ projectId: string; newest: NewestSave; mine: SceneEntry } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Correlation ids for the two exports this toolbar can be waiting on, or null
  // when it is waiting on neither. These replace the plain pending-flags that
  // used to consume whichever export landed first, whoever triggered it
  // (PF-1103); holding the id is what makes "is this mine?" answerable.
  const pendingDownloadRef = useRef<string | null>(null);
  // Set when a cloud save is requested so the matching forge:scene-exported
  // event handler performs the PUT to /api/projects/{id} (PF-540).
  const pendingCloudSaveRef = useRef<string | null>(null);

  // Listen for SCENE_EXPORTED to trigger file download or cloud save
  useEffect(() => {
    const handleExported = (e: CustomEvent<SceneExportedDetail>) => {
      const downloadId = pendingDownloadRef.current;
      if (downloadId !== null && isSceneExportResponseFor(downloadId, e.detail)) {
        pendingDownloadRef.current = null;
        downloadSceneFile(e.detail.json, e.detail.name);
        // Without a project the file is the author's only save. The copy that auto-save makes is not one.
        if (!projectId) {
          setCloudModified(false);
          setOpenSceneModified(false);
        }
      }

      const cloudSaveId = pendingCloudSaveRef.current;
      if (cloudSaveId !== null && isSceneExportResponseFor(cloudSaveId, e.detail) && projectId) {
        pendingCloudSaveRef.current = null;
        const { json, name } = e.detail;
        // Persist the music arrangement alongside the scene (#9854) so it
        // survives save → reopen through the same project payload.
        const arrangement = useMusicArrangementStore.getState().serialize();
        setCloudSaveStatus('saving');
        // What changes from here on is not in this save.
        setCloudModified(false);
        setOpenSceneModified(false);
        const forgetAdded = rememberAddedSets(projectId);
        void saveSceneToCloud(projectId, name, json, arrangement).then(async (result) => {
          // Another project can be open by now.
          if (useEditorStore.getState().projectId !== projectId) return;
          if (result.ok && result.savedAt) {
            setLastCloudSave(result.savedAt);
            forgetAdded();
            if (result.isPartial) setCloudModified(true);
            dismissToast(CLOUD_SAVE_TOAST);
            if (result.message) showPersistentInfo(result.message, { id: CLOUD_SAVE_TOAST });
            // The scene first: a file that fails must not cost the person their edits.
            if (useProjectAssets.getState().uploading.size > 0) setCloudSaveStatus('storing_files');
            await uploadsSettled();
            // Another project may be open by now, with files of its own.
            if (useEditorStore.getState().projectId !== projectId) return;
            const missing = filesNotStored();
            setCloudSaveStatus(missing.length > 0 ? 'files_missing' : 'saved');
            if (missing.length === 0) dismissToast(FILES_NOT_STORED_TOAST);
            // Where nothing is stored at all, that is said once, not on every save.
            else if (useProjectAssets.getState().storage === 'off') noticeFilesAreNotKept();
            else if (shouldTellNotStored(missing)) showPersistentError(filesNotStoredMessage(missing), { id: FILES_NOT_STORED_TOAST });
            return;
          }
          setCloudSaveStatus('error');
          setCloudModified(true);
          setOpenSceneModified(true);
          if (result.conflict) setConflict({ projectId, ...result.conflict });
          else showPersistentError(result.message ?? 'Your project was not saved to the cloud. Try again.', { id: CLOUD_SAVE_TOAST });
        });
      }
    };
    window.addEventListener(SCENE_EXPORTED_EVENT, handleExported as EventListener);
    return () => window.removeEventListener(SCENE_EXPORTED_EVENT, handleExported as EventListener);
  }, [projectId, setCloudSaveStatus, setLastCloudSave, setCloudModified, setOpenSceneModified]);

  const handleSave = useCallback(() => {
    if (sceneLoadError) {
      showError(`${sceneLoadError.reason} Saving is disabled until a scene loads successfully.`);
      return;
    }
    const requestId = newSceneExportRequestId();
    pendingDownloadRef.current = requestId;
    // Stage the registry as it stands RIGHT NOW, before the async round trip —
    // not whatever it holds when the answer lands (scene.FR-1 N1 BUG-3).
    stagePrefabInstancesForExport(requestId, loadPrefabInstances());
    saveScene(requestId);
  }, [saveScene, sceneLoadError]);

  /**
   * Trigger a cloud save. Records the request id so the matching
   * forge:scene-exported event completes the PUT to /api/projects/{id} (PF-540).
   */
  const handleCloudSave = useCallback(() => {
    if (!projectId) return;
    if (sceneLoadError) {
      // Same refusal as `handleSave`, and the consequential one: without it the
      // pending-ref would be armed for an export the store never dispatches, so
      // the cloud-save indicator would sit on 'saving' forever (#10056).
      showError(`${sceneLoadError.reason} Your saved project was left untouched.`);
      return;
    }
    const requestId = newSceneExportRequestId();
    pendingCloudSaveRef.current = requestId;
    // Same request-time staging as `handleSave` — see its comment.
    stagePrefabInstancesForExport(requestId, loadPrefabInstances());
    saveToCloud(requestId);
  }, [projectId, saveToCloud, sceneLoadError]);

  const handleReplaceNewer = () => {
    if (!conflict) return;
    replaceNewerSave(conflict.projectId, conflict.newest);
    setConflict(null);
    // Exported again, because the author can have gone on working.
    handleCloudSave();
  };

  const handleOpenNewer = () => {
    if (!conflict) return;
    try {
      keepScenesHere(conflict.projectId, [conflict.mine]);
      keepSetForLater(conflict.projectId);
    } catch (error) {
      console.error('[Scenes] The scene, or the menus and conversations, could not be kept in this browser:', error);
      showError(`This browser has no room to keep your version of the scene "${conflict.mine.name.slice(0, 40)}", or your menus and conversations. `
        + 'Nothing was changed. Cancel and download the scene as a file, or free up browser storage, and try again.');
      return;
    }
    window.location.reload();
  };

  const handleLoad = useCallback(async () => {
    const json = await openSceneFilePicker();
    if (!json) return;
    // First, because the question below and `loadScene` have to see the same file.
    let file: ReturnType<typeof turnOffFileScripts>;
    try {
      file = turnOffFileScripts(json);
    } catch {
      // It is nested too deeply, which `loadScene` refuses in the same words.
      const refusal = { kind: 'unreadable' } as const;
      showSceneLoadRefusal(`The scene was not loaded. ${describeSceneLoadRefusal(refusal)} The current scene is unchanged.`, refusal);
      return;
    }
    // Its menus, HUDs and dialogue would join the project's (#10571). Ask before anything is loaded.
    let projectSet: SetChoice = 'both';
    // For a file that cannot be read this is `null`, and `loadScene` refuses it below.
    const plan = planFileSet(file.json, 'both', { scenes, activeSceneId });
    if (plan?.differs) {
      const choice = await useProjectSetChoiceStore.getState().ask({ source: 'file', ...plan });
      if (choice === null) return;
      projectSet = choice;
    }
    // The scene currently on screen stays on screen if the import is rejected,
    // so this must not strand the editor: the toast below is the whole report
    // and saving of the current scene stays enabled (#10056).
    let accepted: boolean;
    try {
      accepted = loadScene(file.json, { rejectionStrandsEditor: false, projectSet });
    } catch (error) {
      // A THROWN dispatch is re-raised after `loadScene` has locked saving
      // (#10079, #10202): the import may have half-applied over the current
      // scene, so "try again" would be the wrong advice and an uncaught throw
      // here would be an unhandled rejection. The helper narrows: only the
      // engine throw gets the reload-and-locked sentence (#10202 review).
      showError(sceneDispatchFailureMessage('The scene could not be opened', error));
      return;
    }
    if (accepted === false) {
      // Parity with the AI/MCP `load_scene` handler, which surfaces the same
      // rejection: without this the scene silently vanishes into a no-op when
      // its embedded prefab graph is rejected or the engine is not ready.
      // `sceneLoadRefusal()` says which of those it was.
      const refusal = sceneLoadRefusal();
      showSceneLoadRefusal(`The scene was not loaded. ${describeSceneLoadRefusal(refusal)} The current scene is unchanged.`, refusal);
      return;
    }
    noticeFileScripts(file.turnedOff, { offer: true });
  }, [loadScene, sceneLoadRefusal, scenes, activeSceneId]);

  /**
   * Report a `newScene()` that returned false, naming the RIGHT cause.
   *
   * The boolean is false for three unrelated facts, and only one of them is
   * the engine refusing. This button is reachable during the window that
   * produces another: the toolbar renders as soon as the editor page does,
   * while the dispatcher is only attached once the WASM engine has finished
   * loading. And the store refuses on its own when browser storage will not
   * clear the prefab-instance registry before the dispatch (#10202 review).
   * Calling either "the engine did not accept a new scene" tells the user
   * their engine refused them when it was never asked — and the three want
   * different reactions (retry in a moment / free up storage / something is
   * wrong with the engine). `newSceneRefusal()` reads the fact the boolean
   * drops; the words are the same ones the AI/MCP `new_scene` handler uses.
   */
  const reportNewSceneFailure = useCallback(() => {
    showError(`${describeNewSceneRefusal(newSceneRefusal())} The current scene is unchanged.`);
  }, [newSceneRefusal]);

  /**
   * `newScene()` for the button and the shortcut. A `false` is reported by
   * cause (`reportNewSceneFailure`). A THROW is the engine failing mid-apply,
   * and `newScene` has already locked saving before re-raising it (#10079,
   * #10202) — so the user is told to reload, not that the scene is unchanged,
   * and the throw does not escape the event handler.
   */
  const runNewScene = useCallback(() => {
    let accepted: boolean;
    try {
      accepted = newScene();
    } catch (error) {
      showError(sceneDispatchFailureMessage('A new scene could not be created', error));
      return;
    }
    if (accepted === false) reportNewSceneFailure();
  }, [newScene, reportNewSceneFailure]);

  const rename = () => {
    const name = editValue.trim();
    if (name !== '' && name !== sceneName) renameOpenScene(name);
  };

  const handleNew = useCallback(async () => {
    // Other scenes, menus and conversations stay, so only the open scene counts.
    // A save that is under way can still fail, and then the scene is in no other place.
    if (sceneModified || openSceneModified || hasScriptDrafts() || cloudSaveStatus === 'saving' || (projectId !== null && await isOpenSceneOnlyHere(projectId))) {
      if (!await confirm('Replace the open scene with a new one? Its unsaved changes will be lost.')) return;
    }
    runNewScene();
  }, [runNewScene, sceneModified, openSceneModified, cloudSaveStatus, projectId, confirm]);

  // The save may run a moment after the key press or the click, and must see the state of then.
  const saveRef = useRef(handleSave);
  const downloadRef = useRef(handleSave);
  useEffect(() => {
    saveRef.current = projectId ? handleCloudSave : handleSave;
    downloadRef.current = handleSave;
  }, [projectId, handleCloudSave, handleSave]);

  // Ctrl+S shortcut
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        // Delegate rather than re-inline the download path: it used to be a copy
        // of handleSave's body, which is one more place the request-id wiring
        // could be forgotten.
        if (e.repeat) return;
        commitPendingEdits(() => saveRef.current());
        // The engine answers with the scene from before Play (#10615). A refusal has
        // its own message.
        if (engineMode !== 'edit' && !sceneLoadError) {
          showInfo('Saving your scene as it was before Play. Changes made during Play are not saved.');
        }
      }
      if (e.ctrlKey && e.shiftKey && e.key === 'N') {
        e.preventDefault();
        // As the button does, which is off while the game runs.
        if (engineMode === 'edit') void handleNew();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [handleNew, engineMode, sceneLoadError]);

  const handleExport = useCallback(() => {
    setShowExportDialog(true);
  }, []);

  const isEdit = engineMode === 'edit';

  return (
    <>
      <ExportDialog isOpen={showExportDialog} onClose={() => setShowExportDialog(false)} />
      <SceneBrowser isOpen={showSceneBrowser} onClose={() => setShowSceneBrowser(false)} />
      <SaveConflictDialog
        open={conflict !== null && conflict.projectId === projectId}
        savedAt={conflict?.newest.updatedAt ?? null}
        onOpenNewer={handleOpenNewer}
        onReplace={handleReplaceNewer}
        onClose={() => setConflict(null)}
      />
      <div className="flex items-center gap-1">
      {/* Scene name (click to edit) */}
      {editing ? (
        <input
          ref={inputRef}
          value={editValue}
          onChange={(e) => setEditValue(e.target.value)}
          onBlur={() => {
            rename();
            setEditing(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              rename();
              setEditing(false);
            }
            if (e.key === 'Escape') setEditing(false);
          }}
          className="w-28 rounded border border-[var(--sf-border)] bg-[var(--sf-bg-surface)] px-1 py-0.5 text-xs text-zinc-200 outline-none focus:border-blue-500"
          autoFocus
        />
      ) : (
        <button
          onClick={() => {
            setEditValue(sceneName);
            setEditing(true);
          }}
          className="max-w-[160px] truncate rounded px-1 py-0.5 text-xs text-zinc-400 hover:bg-[var(--sf-bg-elevated)] hover:text-zinc-200"
          title="Click to rename scene"
        >
          {sceneName}
          {(sceneModified || cloudModified) && <span className="ml-0.5 text-yellow-500">*</span>}
        </button>
      )}

      {/* Undo button */}
      <button
        onClick={undo}
        disabled={!isEdit || !canUndo}
        className="flex h-6 w-6 items-center justify-center rounded text-zinc-400 hover:bg-[var(--sf-bg-elevated)] hover:text-zinc-200 disabled:opacity-30"
        title={canUndo && undoDescription ? `Undo: ${undoDescription} (Ctrl+Z)` : 'Undo (Ctrl+Z)'}
        aria-label={canUndo && undoDescription ? `Undo: ${undoDescription}` : 'Undo'}
      >
        <Undo2 size={13} />
      </button>

      {/* Redo button */}
      <button
        onClick={redo}
        disabled={!isEdit || !canRedo}
        className="flex h-6 w-6 items-center justify-center rounded text-zinc-400 hover:bg-[var(--sf-bg-elevated)] hover:text-zinc-200 disabled:opacity-30"
        title={canRedo && redoDescription ? `Redo: ${redoDescription} (Ctrl+Shift+Z)` : 'Redo (Ctrl+Shift+Z)'}
        aria-label={canRedo && redoDescription ? `Redo: ${redoDescription}` : 'Redo'}
      >
        <Redo2 size={13} />
      </button>

      <div className="mx-0.5 h-4 w-px bg-[var(--sf-border)]" />

      {/* Save button */}
      <button
        onClick={() => commitPendingEdits(() => saveRef.current())}
        disabled={!isEdit}
        className="flex h-6 w-6 items-center justify-center rounded text-zinc-400 hover:bg-[var(--sf-bg-elevated)] hover:text-zinc-200 disabled:opacity-30"
        title={!isEdit ? 'Press Stop to save here. Ctrl+S, or Cmd+S on a Mac, saves the scene as it was before Play.'
          : projectId ? 'Save the project to the cloud (Ctrl+S, or Cmd+S on a Mac)' : 'Save (Ctrl+S, or Cmd+S on a Mac)'}
        aria-label="Save"
      >
        <Save size={13} />
      </button>

      {/* Without a project, Save does this. */}
      {projectId && (
        <button
          onClick={() => commitPendingEdits(() => downloadRef.current())}
          disabled={!isEdit}
          className="flex h-6 w-6 items-center justify-center rounded text-zinc-400 hover:bg-[var(--sf-bg-elevated)] hover:text-zinc-200 disabled:opacity-30"
          title="Download this scene as a .forge file"
          aria-label="Download as a file"
        >
          <FileDown size={13} />
        </button>
      )}

      {/* Cloud save indicator — accessible with live region for screen readers */}
      {projectId && (
        <div
          role="status"
          aria-live="polite"
          tabIndex={0}
          className="flex h-6 w-6 items-center justify-center rounded focus:outline-none focus:ring-1 focus:ring-amber-500"
          title={
            cloudSaveStatus === 'saved' ? 'Saved to cloud' :
            cloudSaveStatus === 'saving' ? 'Saving to cloud...' :
            cloudSaveStatus === 'storing_files' ? STORING_FILES_LABEL :
             cloudSaveStatus === 'files_missing' ? FILES_MISSING_LABEL :
            cloudSaveStatus === 'error' ? 'Cloud save error' :
            'Not saved'
          }
        >
          {cloudSaveStatus === 'saved' && <Cloud size={13} className="text-green-500" aria-hidden="true" />}
          {(cloudSaveStatus === 'saving' || cloudSaveStatus === 'storing_files') && <Loader2 size={13} className="animate-spin text-blue-500" aria-hidden="true" />}
          {cloudSaveStatus === 'files_missing' && <CloudAlert size={13} className="text-amber-500" aria-hidden="true" />}
          {cloudSaveStatus === 'error' && <CloudOff size={13} className="text-red-500" aria-hidden="true" />}
          {/* Visually hidden text for aria-live announcement — DOM text content
              is required for screen readers to detect changes in live regions. */}
          <span className="sr-only">
            {cloudSaveStatus === 'saved' ? 'Saved to cloud' :
             cloudSaveStatus === 'saving' ? 'Saving to cloud...' :
             cloudSaveStatus === 'storing_files' ? STORING_FILES_LABEL :
             cloudSaveStatus === 'files_missing' ? FILES_MISSING_LABEL :
             cloudSaveStatus === 'error' ? 'Cloud save error' :
             'Not saved'}
          </span>
        </div>
      )}

      {/* Load button */}
      <button
        onClick={handleLoad}
        disabled={!isEdit}
        className="flex h-6 w-6 items-center justify-center rounded text-zinc-400 hover:bg-[var(--sf-bg-elevated)] hover:text-zinc-200 disabled:opacity-30"
        title="Load Scene"
        aria-label="Load scene"
      >
        <FolderOpen size={13} />
      </button>

      {/* New Scene button */}
      <button
        onClick={handleNew}
        disabled={!isEdit}
        className="flex h-6 w-6 items-center justify-center rounded text-zinc-400 hover:bg-[var(--sf-bg-elevated)] hover:text-zinc-200 disabled:opacity-30"
        title="New Scene (Ctrl+Shift+N)"
        aria-label="New scene"
      >
        <FilePlus size={13} />
      </button>

      {/* Scenes browser button */}
      <button
        onClick={() => setShowSceneBrowser(true)}
        className="flex h-6 w-6 items-center justify-center rounded text-zinc-400 hover:bg-[var(--sf-bg-elevated)] hover:text-zinc-200"
        title="Browse Scenes"
        aria-label="Browse scenes"
      >
        <Layers size={13} />
      </button>

      {/* Export button */}
      <button
        onClick={handleExport}
        disabled={!isEdit}
        className="flex h-6 w-6 items-center justify-center rounded text-zinc-400 hover:bg-[var(--sf-bg-elevated)] hover:text-zinc-200 disabled:opacity-30"
        title="Export Game"
        aria-label="Export game"
        data-testid="scene-toolbar-export"
      >
        <Download size={13} />
      </button>
    </div>
    <ConfirmDialogPortal />
    </>
  );
}
