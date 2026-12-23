/**
 * What this tab may do with the project's scene list in the browser's storage (#10600).
 *
 * All tabs of a browser share one list, but each has a version of the project of its own. So a
 * tab may change the list only while both are based on the same save. `sceneManager` asks here
 * before it hands out or stores a list, so every way to change a scene goes through this.
 *
 * A leaf module: `sceneManager` is reachable from API routes and must not load a store.
 */

import { isSameScene } from './sceneContent';
import type { ProjectScenes, SceneEntry } from './sceneManager';

/** The list cannot be changed in this tab. The message is for the author. */
export class SceneListError extends Error {}

export const SAVED_ELSEWHERE = 'This project was saved in another tab since you opened it here, so its scenes cannot be changed in this tab. '
  + 'Save first: the editor then asks which version to keep. Reloading instead can lose your latest changes.';
const LIST_IS_GONE = 'The list of scenes is no longer in this browser\'s storage. Reload the page to get it back from the cloud. '
  + 'Download the open scene first if it has changes.';
const NO_ROOM_FOR_BOTH = 'Another version of this scene is only in this browser, and there is no room to keep both, so nothing was changed. '
  + 'In the Scene Browser you can download the other version, delete old checkpoints to free up space, and try again.';

export interface SceneListTab {
  projectId: string;
  /** The save that this tab's version of the project is based on. */
  revision: number;
  /** Why the list cannot be used at all, or `null`. */
  blocked: string | null;
  /**
   * The scene in this tab's engine. `seen` is the time of its entry, and `data` its content, when
   * this tab opened or stored it. `seen` is `null` when the list has a version that this tab has not opened.
   */
  open: { id: string; name: string; seen: string | null; data: SceneEntry['data'] } | null;
  /** Keep a version of a scene that is about to be replaced and that this tab has not seen. @throws When there is no room. */
  keepAside: (entry: SceneEntry) => void;
  /** Something in the list changed that the cloud does not have. */
  onChange: () => void;
}

let tab: SceneListTab | null = null;

/** Begin with a project, or `null` for one that has no save number to compare. */
export function followSceneList(next: SceneListTab | null): void {
  tab = next;
}

export const sceneListTab = (projectId: string | null): SceneListTab | null => (tab !== null && tab.projectId === projectId ? tab : null);

/** Run `change` as if this tab had no version of its own, to add something to the list that replaces nothing. */
export function withoutListCheck<T>(change: () => T): T {
  const kept = tab;
  tab = null;
  try {
    return change();
  } finally {
    tab = kept;
  }
}

/**
 * The stored list as this tab sees it: its own scene is the open one, whatever another tab has open.
 * @param isStored `false` when nothing is stored and `list` is only a placeholder.
 * @throws {SceneListError} When this tab must not use it.
 */
export function listForTab(list: ProjectScenes, isStored: boolean, projectId: string | null): ProjectScenes {
  const own = sceneListTab(projectId);
  if (!own) return list;
  if (own.blocked !== null) throw new SceneListError(own.blocked);
  if (!isStored) throw new SceneListError(LIST_IS_GONE);
  if (list.basedOn !== own.revision) throw new SceneListError(SAVED_ELSEWHERE);
  const { open } = own;
  if (!open) return list;
  if (list.scenes.some(({ id }) => id === open.id)) return { ...list, activeSceneId: open.id };
  // Another tab deleted it. It is still open here, and what is in it must not go into another scene.
  const now = new Date().toISOString();
  const entry: SceneEntry = { id: open.id, name: open.name, isStartScene: false, data: null, createdAt: now, updatedAt: now };
  return { ...list, activeSceneId: open.id, scenes: [...list.scenes, entry] };
}

/** Whether two lists have the same scenes, in the same order. */
const isSameList = (a: ProjectScenes, b: ProjectScenes) => a.scenes.length === b.scenes.length && a.scenes.every((entry, index) => {
  const other = b.scenes[index];
  return entry.id === other.id && entry.name === other.name && entry.isStartScene === other.isStartScene && isSameScene(entry.data, other.data);
});

/**
 * Check a list that this tab is about to store.
 * @param stored What is in the storage now.
 * @returns The list to store, and what to call once it is.
 * @throws {SceneListError} When it would replace what this tab does not know.
 */
export function beforeListIsStored(next: ProjectScenes, stored: ProjectScenes | null, projectId: string | null): { list: ProjectScenes; done: () => void } {
  const own = sceneListTab(projectId);
  if (!own) return { list: next, done: () => {} };
  if (own.blocked !== null) throw new SceneListError(own.blocked);
  if (stored === null) throw new SceneListError(LIST_IS_GONE);
  if (stored.basedOn !== own.revision) throw new SceneListError(SAVED_ELSEWHERE);

  const find = (list: ProjectScenes, id: string | undefined) => list.scenes.find((entry) => entry.id === id);
  const before = find(stored, own.open?.id);
  const after = find(next, own.open?.id);
  const hasOther = before?.data != null && before.updatedAt !== own.open?.seen;
  let list = next;
  let isReplaced = after !== undefined && !isSameScene(before?.data ?? null, after.data);
  if (hasOther && isReplaced && own.open?.seen != null && isSameScene(after!.data, own.open.data)) {
    // Another tab has changed this scene, and this one has only looked at it.
    list = { ...next, scenes: next.scenes.map((entry) => (entry === after ? { ...entry, data: before.data, updatedAt: before.updatedAt } : entry)) };
    isReplaced = false;
  }
  if (hasOther && isReplaced) {
    try {
      own.keepAside(before);
    } catch (error) {
      console.error('[Scenes] The other version of the open scene could not be kept:', error);
      throw new SceneListError(NO_ROOM_FOR_BOTH);
    }
  }
  return {
    list: { ...list, basedOn: own.revision },
    done: () => {
      const active = find(list, list.activeSceneId);
      if (active) {
        // Without another tab's version there, whatever is stored now is this tab's.
        const isOwn = active.id !== own.open?.id || isReplaced || !hasOther;
        own.open = isOwn ? { id: active.id, name: active.name, seen: active.updatedAt, data: active.data } : { ...own.open!, name: active.name };
      }
      if (!isSameList(list, stored)) own.onChange();
    },
  };
}
