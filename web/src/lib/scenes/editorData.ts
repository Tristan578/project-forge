/**
 * The one list of the data that the editor keeps itself and that is saved in the scene file (#10572).
 *
 * The engine knows nothing about it: it ignores these keys in a scene that it loads, and never
 * writes them. So the editor has to take the data out of every scene that it opens. To add a kind
 * of data, add an entry here. Every way to open a scene goes through the functions below.
 *
 * Only what belongs to the whole project needs more: `projectSet.ts` knows how to join the
 * project's own with that of a file.
 */

import { readArrangementFromSceneData, useMusicArrangementStore } from '@/lib/music/arrangementStore';
import type { CompletionMode } from '@/lib/playMode/completionMode';
import { installScenePrefabs } from '@/lib/prefabs/prefabSceneFold';
import { useDialogueStore } from '@/stores/dialogueStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { readCompletionModeFromSceneData, stageSceneCompletionMode } from './sceneCompletionMode';
import { readDialogueFromSceneData } from './sceneDialogue';
import { readGameUiFromSceneData } from './sceneGameUi';

export interface OpenOptions {
  /** The scene is the project itself, so what belongs to the project comes from it, too. */
  isProject?: boolean;
  /** The author could edit before the engine was there. Those edits stay, and this is the live mode. */
  edited?: { completionMode: CompletionMode | undefined } | undefined;
}

interface EditorData {
  /** All scenes of the project share it, so opening another of them leaves it alone. */
  ofProject?: true;
  /**
   * Put it in place before the engine is asked for the scene, because it has to be there the moment the
   * scene is.
   * @returns How to take that back, or `null` when the scene cannot be opened with what it has.
   */
  stage?: (scene: unknown, options: OpenOptions) => (() => void) | null;
  /** Make what the scene has the live data. The scene is untrusted, and one without the data clears it. */
  open?: (scene: unknown) => void;
}

/** By name only so that a test can say which one is missing. */
export const EDITOR_DATA: Record<string, EditorData> = {
  prefabs: { stage: installScenePrefabs },
  completionMode: {
    stage: (scene, { edited }) => stageSceneCompletionMode(edited ? edited.completionMode : readCompletionModeFromSceneData(scene)),
  },
  music: { open: (scene) => useMusicArrangementStore.getState().hydrate(readArrangementFromSceneData(scene)) },
  gameUi: { ofProject: true, open: (scene) => useUIBuilderStore.getState().loadScreens(readGameUiFromSceneData(scene)) },
  dialogue: { ofProject: true, open: (scene) => useDialogueStore.getState().loadTrees(readDialogueFromSceneData(scene)) },
};

/** What the editor holds for a scene that the engine has not accepted yet. */
export interface StagedEditorData {
  /** The engine has accepted the scene. */
  commit: () => void;
  /** It has not, and the last scene is still open. */
  rollback: () => void;
}

/**
 * Get the editor's data ready for a scene, before the engine is asked for it.
 * @param scene The parsed scene, untrusted, or `undefined` when it could not be parsed. `{}` is an empty one.
 * @returns `null` when the scene cannot be opened. Nothing has changed then.
 */
export function stageEditorData(scene: unknown, options: OpenOptions = {}): StagedEditorData | null {
  const undo: Array<() => void> = [];
  const rollback = () => {
    for (const takeBack of undo) {
      // The caller is about to report why the scene did not open. Nothing here may take the place of that.
      try {
        takeBack();
      } catch (error) {
        console.error('[Scenes] Failed to take back data of a scene that did not open:', error);
      }
    }
  };
  for (const { stage } of Object.values(EDITOR_DATA)) {
    if (!stage) continue;
    const takeBack = stage(scene, options);
    if (!takeBack) {
      rollback();
      return null;
    }
    undo.push(takeBack);
  }
  const commit = () => {
    if (options.edited) return;
    openEditorData(scene, ({ ofProject }) => !ofProject || options.isProject === true);
  };
  return { commit, rollback };
}

function openEditorData(scene: unknown, which: (data: EditorData) => boolean): void {
  for (const data of Object.values(EDITOR_DATA)) if (which(data)) data.open?.(scene);
}
