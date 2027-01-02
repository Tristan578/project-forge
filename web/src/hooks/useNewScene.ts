'use client';

import { useCallback, useLayoutEffect, useRef } from 'react';
import { useConfirmDialog } from '@/hooks/useConfirmDialog';
import { isOpenSceneOnlyHere } from '@/lib/projects/cloudScenes';
import { sceneDispatchFailureMessage } from '@/lib/scenes/engineDispatchThrew';
import { describeNewSceneRefusal } from '@/lib/scenes/newSceneRefusal';
import { showError } from '@/lib/toast';
import { getSceneReplacementRevision, useEditorStore } from '@/stores/editorStore';
import { hasScriptDrafts } from '@/stores/scriptDraftStore';

/** Replace the open scene with a new one, after a question when something would be lost. `NewSceneQuestion` draws it. */
export function useNewScene({ aboveNotice = false }: { aboveNotice?: boolean } = {}) {
  const newScene = useEditorStore((s) => s.newScene);
  const newSceneRefusal = useEditorStore((s) => s.newSceneRefusal);
  const sceneModified = useEditorStore((s) => s.sceneModified);
  const openSceneModified = useEditorStore((s) => s.openSceneModified);
  const projectId = useEditorStore((s) => s.projectId);
  const { confirm, ConfirmDialogPortal } = useConfirmDialog({ aboveNotice });
  const request = useRef(0);
  useLayoutEffect(() => () => { request.current += 1; }, []);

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
    const ticket = ++request.current;
    // The notice's recovery belongs to the specific project and scene that
    // asked for it. Preemption/unmount also invalidates this ticket before
    // an asynchronous cloud check or confirmation may finish.
    const origin = aboveNotice ? useEditorStore.getState() : null;
    const originReplacement = origin ? getSceneReplacementRevision() : null;
    const current = () => ticket === request.current && (!origin || (
      useEditorStore.getState().projectId === origin.projectId &&
      useEditorStore.getState().projectRevision === origin.projectRevision &&
      useEditorStore.getState().activeSceneId === origin.activeSceneId &&
      useEditorStore.getState().sceneLoadCount === origin.sceneLoadCount &&
      getSceneReplacementRevision() === originReplacement &&
      useEditorStore.getState().sceneOperationRevision === origin.sceneOperationRevision &&
      useEditorStore.getState().sceneLoadError === origin.sceneLoadError
    ));
    // Other scenes, menus and conversations stay, so only the open scene counts.
    const dirty = sceneModified || openSceneModified || hasScriptDrafts() || (projectId !== null && await isOpenSceneOnlyHere(projectId));
    if (!current()) return;
    const latest = aboveNotice ? useEditorStore.getState() : null;
    if (dirty || latest?.sceneModified || latest?.openSceneModified || hasScriptDrafts()) {
      if (!await confirm('Replace the open scene with a new one? Its unsaved changes will be lost.')) return;
    }
    if (current()) runNewScene();
  }, [runNewScene, sceneModified, openSceneModified, projectId, confirm, aboveNotice]);

  return { newScene: handleNew, NewSceneQuestion: ConfirmDialogPortal };
}
