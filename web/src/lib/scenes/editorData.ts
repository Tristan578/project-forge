/**
 * The one list of the data that the editor keeps itself and that is saved in the scene file (#10572).
 *
 * The engine knows nothing about it: it ignores these keys in a scene that it loads, and never
 * writes them. So the editor has to add the data to every scene that it saves, and take it out of
 * every scene that it opens. To add a kind of data, add an entry here. Every way in and out of a
 * scene goes through the functions below.
 *
 * Only what belongs to the whole project needs more: `projectSet.ts` knows how to join the
 * project's own with that of a file.
 */

import { foldArrangementIntoSceneJson, readArrangementFromSceneData, useMusicArrangementStore } from '@/lib/music/arrangementStore';
import { ARRANGEMENT_SCENE_DATA_KEY } from '@/lib/music/arrangementTypes';
import type { CompletionMode } from '@/lib/playMode/completionMode';
import { foldExportedSceneJson, installScenePrefabs } from '@/lib/prefabs/prefabSceneFold';
import { useDialogueStore } from '@/stores/dialogueStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import {
  COMPLETION_MODE_SCENE_KEY, foldCompletionModeIntoSceneJson, readCompletionModeFromSceneData, stageSceneCompletionMode,
} from './sceneCompletionMode';
import { DIALOGUE_SCENE_KEY, foldDialogueIntoSceneJson, readDialogueFromSceneData } from './sceneDialogue';
import { foldGameUiIntoSceneJson, GAME_UI_SCENE_KEY, readGameUiFromSceneData } from './sceneGameUi';

/** The part of the editor store that is saved here. The store imports this module, so it comes as an argument. */
export interface EditorScene {
  sceneGraph?: { completionMode?: CompletionMode | undefined };
  hydrateCompletionMode?: (mode: CompletionMode | undefined) => void;
}

interface EditorDataStore {
  getState: () => { editedSinceLoad: () => boolean; markSaved: () => void };
  setState: (state: object) => void;
  subscribe: (listener: () => void) => () => void;
}

export interface OpenOptions {
  /** The scene is the project itself, so what belongs to the project comes from it, too. */
  isProject?: boolean;
  /** The author could edit before the engine was there. Those edits stay, and this is the live mode. */
  edited?: { completionMode: CompletionMode | undefined } | undefined;
}

interface EditorData {
  /** Its keys in the scene file. */
  keys: readonly string[];
  /**
   * Add the live data to a scene file. Without any, or when the text cannot be parsed, it comes back as it is.
   * @param requestId The export that this is the answer to, when it was asked for by name.
   */
  write: (json: string, editor: EditorScene, requestId: string | undefined) => string;
  /** All scenes of the project share it, so opening another of them leaves it alone. */
  ofProject?: true;
  /**
   * Put it in place before the engine is asked for the scene, because it has to be there the moment the
   * scene is.
   * @returns How to take that back, or `null` when the scene cannot be opened with what it has.
   */
  stage?: (scene: unknown, options: OpenOptions) => (() => void) | null;
  /**
   * Make what the scene has the live data. The scene is untrusted, and one without the data clears it.
   * @param editor Given when the author can edit a project before the engine is there. What `stage` puts
   *   in place arrives with the engine's answer otherwise.
   */
  open?: (scene: unknown, editor?: EditorScene) => void;
  /** Its own store, which knows whether it was edited. The editor store and the engine mark the scene themselves. */
  store?: EditorDataStore;
  /** What of its store is saved. The store holds more, such as what is selected. */
  saved?: () => readonly unknown[];
  /**
   * Remember the live data without a store of its own, to put it back when a checkpoint did not
   * open. What `stage` takes back itself needs none.
   */
  keep?: (editor: EditorScene) => () => void;
}

/** By name only so that a test can say which one is missing. */
export const EDITOR_DATA: Record<string, EditorData> = {
  prefabs: {
    keys: ['prefabInstances', 'prefabDefinitions'],
    write: (json, _editor, requestId) => foldExportedSceneJson(json, requestId),
    stage: installScenePrefabs,
  },
  completionMode: {
    keys: [COMPLETION_MODE_SCENE_KEY],
    write: (json, editor) => foldCompletionModeIntoSceneJson(json, editor.sceneGraph?.completionMode),
    stage: (scene, { edited }) => stageSceneCompletionMode(edited ? edited.completionMode : readCompletionModeFromSceneData(scene)),
    open: (scene, editor) => editor?.hydrateCompletionMode?.(readCompletionModeFromSceneData(scene)),
    // The engine reports the scene that comes back as a new one, and that takes what is staged.
    keep: (editor) => {
      const mode = editor.sceneGraph?.completionMode;
      return () => { stageSceneCompletionMode(mode); };
    },
  },
  music: {
    keys: [ARRANGEMENT_SCENE_DATA_KEY],
    write: (json) => foldArrangementIntoSceneJson(json, useMusicArrangementStore.getState().serialize()),
    open: (scene) => useMusicArrangementStore.getState().hydrate(readArrangementFromSceneData(scene)),
    store: useMusicArrangementStore,
    saved: () => [useMusicArrangementStore.getState().arrangement],
  },
  gameUi: {
    keys: [GAME_UI_SCENE_KEY],
    ofProject: true,
    write: (json) => foldGameUiIntoSceneJson(json, useUIBuilderStore.getState().serialize()),
    open: (scene) => useUIBuilderStore.getState().loadScreens(readGameUiFromSceneData(scene)),
    store: useUIBuilderStore,
    saved: () => [useUIBuilderStore.getState().screens, useUIBuilderStore.getState().globalTheme],
  },
  dialogue: {
    keys: [DIALOGUE_SCENE_KEY],
    ofProject: true,
    write: (json) => foldDialogueIntoSceneJson(json, useDialogueStore.getState().dialogueTrees),
    open: (scene) => useDialogueStore.getState().loadTrees(readDialogueFromSceneData(scene)),
    store: useDialogueStore,
    saved: () => [useDialogueStore.getState().dialogueTrees],
  },
};

/** Whether the editor put this key into the scene file, so that the engine never gives it back. */
export const isEditorDataKey = (key: string): boolean => Object.values(EDITOR_DATA).some(({ keys }) => keys.includes(key));

/**
 * Turn what the engine exported into a scene file, with the live data of the editor in it.
 * It is read now: an export answers within a frame, and a capture before another scene opens
 * always finishes before that one is asked for.
 */
export function writeEditorData(json: string, editor: EditorScene, requestId?: string): string {
  return Object.values(EDITOR_DATA).reduce((written, { write }) => write(written, editor, requestId), json);
}

/** Remember the live data. @returns How to put it back, with what can be undone. */
export function keepEditorData(editor: EditorScene): () => void {
  const putBack = Object.values(EDITOR_DATA).map(({ store, keep }) => {
    const state = store?.getState();
    return state ? () => { store?.setState(state); } : keep?.(editor);
  });
  return () => { for (const back of putBack) back?.(); };
}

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
    openEditorData(scene, 'scene');
    if (options.isProject) openEditorData(scene, 'project');
  };
  return { commit, rollback };
}

/**
 * Make the data of a scene the live data.
 * @param owner Whether to open what belongs to the whole project, or what belongs to the scene.
 * @param editor Given when a project opens, to have everything there before the engine is.
 */
export function openEditorData(scene: unknown, owner: 'project' | 'scene', editor?: EditorScene): void {
  for (const { ofProject, open } of Object.values(EDITOR_DATA)) if ((ofProject ? 'project' : 'scene') === owner) open?.(scene, editor);
}

const stores = () => Object.values(EDITOR_DATA).flatMap(({ store }) => store ?? []);

/** Whether the author changed any of it since it was loaded or saved. */
export const isEditorDataEdited = (): boolean => stores().some((store) => store.getState().editedSinceLoad());

/** An export has all of it now. */
export const editorDataSaved = (): void => { for (const store of stores()) store.getState().markSaved(); };

/** Call `listener` when any of it changes. The engine knows nothing about that. @returns How to stop. */
export function onEditorDataEdit(listener: () => void): () => void {
  const stop = Object.values(EDITOR_DATA).map(({ store, saved = () => [] }) => {
    let before = saved();
    return store?.subscribe(() => {
      const now = saved();
      const isSame = now.every((value, index) => value === before[index]);
      before = now;
      if (!isSame) listener();
    });
  });
  return () => { for (const unsubscribe of stop) unsubscribe?.(); };
}
