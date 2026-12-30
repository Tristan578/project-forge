'use client';

import { useCallback } from 'react';
import { useConfirmDialog } from '@/hooks/useConfirmDialog';
import { isOpenSceneOnlyHere } from '@/lib/projects/cloudScenes';
import { sceneDispatchFailureMessage } from '@/lib/scenes/engineDispatchThrew';
import { describeNewSceneRefusal } from '@/lib/scenes/newSceneRefusal';
import { showError } from '@/lib/toast';
import { useEditorStore } from '@/stores/editorStore';
import { hasScriptDrafts } from '@/stores/scriptDraftStore';

/** Replace the open scene with a new one, after a question when something would be lost. `NewSceneQuestion` draws it. */
export function useNewScene() {
  const newScene = useEditorStore((s) => s.newScene);
  const newSceneRefusal = useEditorStore((s) => s.newSceneRefusal);
  const sceneModified = useEditorStore((s) => s.sceneModified);
  const openSceneModified = useEditorStore((s) => s.openSceneModified);
  const projectId = useEditorStore((s) => s.projectId);
  const { confirm, ConfirmDialogPortal } = useConfirmDialog();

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

  const handleNew = useCallback(async () => {
    // Other scenes, menus and conversations stay, so only the open scene counts.
    if (sceneModified || openSceneModified || hasScriptDrafts() || (projectId !== null && await isOpenSceneOnlyHere(projectId))) {
      if (!await confirm('Replace the open scene with a new one? Its unsaved changes will be lost.')) return;
    }
    runNewScene();
  }, [runNewScene, sceneModified, openSceneModified, projectId, confirm]);

  return { newScene: handleNew, NewSceneQuestion: ConfirmDialogPortal };
}
