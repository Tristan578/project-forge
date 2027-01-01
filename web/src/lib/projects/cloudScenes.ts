/**
 * Opening the scenes of a project from the cloud (#10600), and what this tab knows about the
 * cloud from then on. See `specs/2026-12-23-project-scenes-in-the-cloud.md`.
 */

import { keepSetForLater, openProjectSet } from '@/lib/scenes/projectSet';
import {
  hasStoredProjectScenes, loadProjectScenes, saveOpenedProjectScenes, setDamagedProjectScenesAside, withEarlierSets,
  type ProjectScenes, type SceneEntry, type SceneFileData,
} from '@/lib/scenes/sceneManager';
import { isSameScene } from '@/lib/scenes/sceneContent';
import { followSceneList, sceneListTab, withoutListCheck } from '@/lib/scenes/sceneListTab';
import { keepScenesHere, keepScenesHereOrOffer, showScenesOnlyHere } from '@/lib/scenes/scenesOnlyHere';
import { readSceneId, splitProjectSet } from '@/lib/scenes/sceneSetKeys';
import { isSceneFileEnvelope } from '@/lib/scenes/sceneValidation';
import { isQuotaError } from '@/lib/storage/storageQuota';
import { showPersistentError, showPersistentInfo } from '@/lib/toast';
import { canonical } from '@/lib/utils/canonicalJson';
import { useEditorStore } from '@/stores/editorStore';
import { useScenesOnlyHereStore } from '@/stores/scenesOnlyHereStore';
import { cutName, readSceneList, type SceneItem } from './sceneList';
import { sceneVersion } from './sceneVersion';

/** What `GET /api/projects/[id]` answers, as far as it matters here. */
export interface CloudProject {
  sceneData: unknown;
  updatedAt?: string | undefined;
  /** Missing in the answer of a server from before. */
  saveRevision?: number | undefined;
  scenes?: unknown;
  /** For a project without a list: the scene that people play now. */
  publishedScene?: { id: string | null; name: string | null } | null | undefined;
}

// ---------------------------------------------------------------------------
// What this tab, and this browser, know about the cloud
// ---------------------------------------------------------------------------

/**
 * This tab's view of the project in the cloud. In memory, because two tabs share the browser's
 * storage: a tab that read the other's number there would replace the other's save.
 */
export interface CloudSession {
  projectId: string;
  /** The save that this tab's version of the project is based on. The same as in `sceneListTab`. */
  revision: number;
  /** When that was, in milliseconds, to notice what a server from before has written since. */
  updatedAt: number;
  /** Contents that the cloud has. */
  known: Set<string>;
  /** Whether the cloud has a list of the project's scenes. */
  hasList: boolean;
  /** Whether this browser holds all of the project's scenes. If not, a save leaves the list alone. */
  complete: boolean;
  /** The project was saved without this browser since it was last open here. */
  savedElsewhere: boolean;
  /** Saves whose answer got lost. */
  unconfirmed: Set<string>;
}

let session: CloudSession | null = null;

/** The session of this project, or `null` if it was not opened from a server that knows scenes. */
export const cloudSession = (projectId: string): CloudSession | null => (session?.projectId === projectId ? session : null);

/**
 * What the cloud had when this browser last saved or opened the project: versions by scene.
 * Which save the browser's list is based on is in the list itself (`basedOn`).
 */
interface CloudNote { versions: Record<string, string> }

const noteKey = (projectId: string) => `forge-project-scenes-cloud:v1:project:${encodeURIComponent(projectId)}`;

function readNote(projectId: string): CloudNote | null {
  try {
    const note = JSON.parse(localStorage.getItem(noteKey(projectId)) ?? 'null') as CloudNote | null;
    return typeof note?.versions === 'object' && note.versions !== null ? note : null;
  } catch {
    return null;
  }
}

/** Without it, scenes may be offered that need not be. Nothing is lost, so a failure is only logged. */
export function writeNote(projectId: string, note: CloudNote): void {
  try {
    localStorage.setItem(noteKey(projectId), JSON.stringify(note));
  } catch (error) {
    console.error('[Scenes] What the cloud has of this project could not be noted:', error);
  }
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

/** Everything that is needed to open the project's scenes, loaded. */
export interface LoadedProject {
  projectId: string;
  project: CloudProject;
  /** The project's scenes: the cloud's list, and the open scene if that lacks it. */
  items: SceneItem[] | null;
  /** The cloud's list. */
  listed: SceneItem[] | null;
  /** By version. */
  contents: Map<string, SceneFileData>;
  /** The open scene without the project's menus and dialogue, and its version. */
  open: { id: string | null; scene: SceneFileData; version: string } | null;
  local: ProjectScenes | null;
  damaged: boolean;
  /** Versions of the scenes in this browser, by scene. */
  versions: Map<string, string>;
}

/** Requests at one time. */
const PARALLEL = 4;

/** Run `task` for each, a few at a time. After the first failure no other is started. */
export async function forEachParallel<T>(items: T[], task: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
      try {
        await task(item);
      } catch (error) {
        queue.length = 0;
        throw error;
      }
    }
  }));
}

function readLocal(projectId: string): { local: ProjectScenes | null; damaged: boolean } {
  try {
    return { local: hasStoredProjectScenes(projectId) ? withEarlierSets(loadProjectScenes(projectId)) : null, damaged: false };
  } catch (error) {
    console.error('[Scenes] The scene list in this browser cannot be read:', error);
    return { local: null, damaged: true };
  }
}

/** Whether the browser's list is the one that the cloud has, with later edits. */
const isCurrent = ({ project, items, local }: LoadedProject) =>
  items === null || (local !== null && local.basedOn === project.saveRevision);

const nameOf = ({ metadata }: SceneFileData): string => (metadata?.name.trim() ? cutName(metadata.name) : 'Scene');

/** A name that no scene in the list has. */
function freeName(name: string, items: ReadonlyArray<{ name: string }>): string {
  const taken = new Set(items.map((item) => item.name));
  let free = name;
  for (let n = 1; taken.has(free); n += 1) free = `${name} (from the cloud${n > 1 ? ` ${n}` : ''})`;
  return free;
}

/**
 * Load the scenes that this browser does not have.
 * @throws When one cannot be loaded. The project must not be opened then: it would look as if
 *   the scene did not exist.
 */
export async function loadCloudScenes(projectId: string, project: CloudProject): Promise<LoadedProject> {
  // Another project, or this one before it was opened again, must not decide about this list.
  followSceneList(null);
  const stored = readSceneList(project.scenes);
  const contents = new Map<string, SceneFileData>();
  const scene = isSceneFileEnvelope(project.sceneData) ? splitProjectSet(project.sceneData as unknown as SceneFileData).scene : null;
  const open = scene && { id: readSceneId(project.sceneData), scene, version: await sceneVersion(scene) };
  // What is open is in `sceneData`, whatever the list says: a server from before does not know the
  // list, and can have put a later version or another scene there. The one before has its row.
  const listed = stored?.items.map((item) => (open && item.id === open.id ? { ...item, version: open.version } : item)) ?? null;
  // It can also have put a scene there that the list lacks. That is one more scene of the project.
  const added = listed && open && open.id !== null && !listed.some(({ id }) => id === open.id)
    ? [{ id: open.id, name: freeName(nameOf(open.scene), listed), isStart: false, version: open.version }] : [];
  const items = listed && [...listed, ...added];
  if (open) contents.set(open.version, open.scene);
  for (;;) {
    // Read again after loading, because another tab can have changed the list in the meantime.
    const { local, damaged } = readLocal(projectId);
    const versions = new Map<string, string>();
    for (const { id, data } of local?.scenes ?? []) {
      if (!data) continue;
      const version = await sceneVersion(data);
      versions.set(id, version);
      if (!contents.has(version)) contents.set(version, data);
    }
    const loaded: LoadedProject = { projectId, project, items, listed, contents, open, local, damaged, versions };
    const missing = isCurrent(loaded) ? [] : (items ?? []).flatMap(({ version }) => (version !== null && !contents.has(version) ? [version] : []));
    if (missing.length === 0) return loaded;
    await forEachParallel([...new Set(missing)], async (version) => {
      const response = await fetch(`/api/projects/${projectId}/scenes/${version}`);
      if (!response.ok) throw new Error('A scene of this project could not be loaded. Try again.');
      contents.set(version, ((await response.json()) as { data: SceneFileData }).data);
    });
  }
}

// ---------------------------------------------------------------------------
// Opening
// ---------------------------------------------------------------------------

const quoteNames = (scenes: SceneEntry[]) => {
  const names = [...new Set(scenes.map(({ name }) => `"${name.slice(0, 40)}"`))];
  return names.slice(0, 5).join(', ') + (names.length > 5 ? ` and ${names.length - 5} more` : '');
};

/**
 * In a project from before, what people play is the scene that was open when it was published.
 * That one becomes the start scene, so that publishing again does not change which scene the
 * game is. A start scene that the author chose stays.
 */
function keepPublishedStart(projectId: string, { publishedScene }: CloudProject, setScenes: SetScenes): void {
  const list = loadProjectScenes(projectId);
  if (!publishedScene || !list.scenes[0].isStartScene) return;
  const { id, name } = publishedScene;
  const named = name === null || name === 'Untitled' ? [] : list.scenes.filter((entry) => entry.name === name || entry.data?.metadata?.name === name);
  // The next best is what publishing would have taken until now: the scene that the cloud has.
  const start = list.scenes.find((entry) => entry.id === id) ?? (named.length === 1 ? named[0] : list.scenes.find((entry) => entry.id === list.activeSceneId));
  if (!start || start.isStartScene) return;
  const scenes = list.scenes.map((entry) => ({ ...entry, isStartScene: entry === start }));
  saveOpenedProjectScenes({ ...list, scenes }, projectId);
  setScenes(scenes.map(({ id: sceneId, name: sceneName, isStartScene }) => ({ id: sceneId, name: sceneName, isStartScene })), list.activeSceneId);
}

type SetScenes = Parameters<typeof openProjectSet>[0]['setScenes'];

/** Said once for each project: after that the author knows, and the first save ends it. */
function tellAboutFirstSave(projectId: string, scenes: SceneEntry[]): void {
  const key = `forge-project-scenes-notice:v1:project:${encodeURIComponent(projectId)}`;
  try {
    if (scenes.length === 0 || localStorage.getItem(key) !== null) return;
    localStorage.setItem(key, '1');
  } catch {
    return;
  }
  showPersistentInfo(
    `Until now the cloud had only the open scene of a project. These are only in this browser: ${quoteNames(scenes)}. `
    + 'Save the project to store all of them in the cloud.',
    { id: 'scenes-not-in-cloud' },
  );
}

/** For anything else than full storage. Freeing space would not help then, so nothing may say so. */
const CANNOT_OPEN_LIST = 'The list of scenes of this project could not be opened in this browser, so you can edit only the open one here. '
  + 'Reload the page. If that does not help, write to support@spawnforge.ai.';

const NO_ROOM = 'This browser has no room for all scenes of this project, so you can edit only the open one here. '
  + 'Free up browser storage, for example with old checkpoints in the Scene Browser, and reload the page.';

/**
 * Open what `loadCloudScenes` loaded: the list of scenes, and the project's menus and dialogue.
 * What only this browser has is kept apart and offered. Never throws.
 */
export function openCloudScenes(loaded: LoadedProject, setScenes: SetScenes): void {
  const { projectId, project, items, contents, open, local, versions } = loaded;
  const note = readNote(projectId);
  // Asked once, before the list changes below.
  const current = isCurrent(loaded);
  const changedHere = (id: string) => (note === null || versions.get(id) !== note.versions[id]);
  const aside: SceneEntry[] = [];
  const revision = project.saveRevision;
  let complete = true;
  let reason = NO_ROOM;
  const attempt = (change: () => void) => {
    try {
      change();
    } catch (error) {
      console.error('[Scenes] The scenes of this project could not be stored in this browser:', error);
      complete = false;
      reason = isQuotaError(error) ? NO_ROOM : CANNOT_OPEN_LIST;
    }
  };

  followSceneList(null);
  showScenesOnlyHere(projectId);
  if (!current && items !== null) {
    // The cloud's list is the project. What was here and is not there is kept apart first.
    const inCloud = new Set(items.map(({ version }) => version));
    const stamp = project.updatedAt ?? new Date().toISOString();
    const list: ProjectScenes = {
      version: '1.0',
      // An envelope without the id cannot come from today's editor. `openProjectSet` finds its scene.
      activeSceneId: open?.id ?? items[0].id,
      scenes: items.map(({ id, name, isStart, version }) => ({
        id, name, isStartScene: isStart, createdAt: stamp, updatedAt: stamp, data: version === null ? null : contents.get(version) ?? null,
      })),
      ...(local?.earlierSets ? { earlierSets: local.earlierSets } : {}),
      ...(local?.earlierHidden === undefined ? {} : { earlierHidden: local.earlierHidden }),
    };
    const only = (local?.scenes ?? []).filter(({ id }) => versions.has(id) && !inCloud.has(versions.get(id)!) && changedHere(id));
    attempt(() => {
      const unreadable = list.scenes.filter(({ data }) => data !== null && !isSceneFileEnvelope(data));
      if (unreadable.length > 0) throw new Error(`These scenes cannot be read by this version of the editor: ${quoteNames(unreadable)}`);
      if (loaded.damaged) setDamagedProjectScenesAside(projectId);
      keepScenesHereOrOffer(projectId, only);
      saveOpenedProjectScenes(list, projectId);
      aside.push(...only);
    });
  }

  openProjectSet({ projectId, sceneData: project.sceneData, setScenes });

  if (complete && items === null && note === null) attempt(() => keepPublishedStart(projectId, project, setScenes));

  let active: SceneEntry | undefined;
  /** The list has another version of the open scene than the engine, and there was no room to keep it apart. */
  let isOtherInList = false;
  if (complete && revision !== undefined) {
    attempt(() => {
      const list = loadProjectScenes(projectId);
      active = list.scenes.find(({ id }) => id === list.activeSceneId);
      const entry = active;
      let scenes = list.scenes;
      if (entry && open) {
        const version = versions.get(entry.id);
        // A list from before has no note. Only its time could tell which one is later, and clocks can be
        // wrong, so the author decides.
        if (current && version !== undefined && version !== open.version && changedHere(entry.id)) {
          try {
            keepScenesHereOrOffer(projectId, [entry]);
            aside.push(entry);
          } catch (error) {
            console.error('[Scenes] The version of the open scene in this browser could not be kept apart:', error);
            isOtherInList = true;
          }
        }
        // The engine shows the cloud's version of the open scene, so the list gets that one, too.
        if (!isOtherInList) scenes = scenes.map((other) => (other === entry ? { ...entry, data: open.scene } : other));
      }
      saveOpenedProjectScenes({ ...list, scenes, basedOn: revision }, projectId);
      const stored = Object.fromEntries((items ?? []).flatMap(({ id, version }) => (version === null ? [] : [[id, version]])));
      writeNote(projectId, { versions: { ...stored, ...(entry && open ? { [entry.id]: open.version } : {}) } });
    });
  }

  session = revision === undefined ? null : {
    projectId, revision, updatedAt: Date.parse(project.updatedAt ?? ''), complete, hasList: items !== null, unconfirmed: new Set(),
    savedElsewhere: !current, known: new Set((items ?? []).flatMap(({ version }) => version ?? [])),
  };
  if (revision !== undefined) {
    const openName = items?.find(({ id }) => id === open?.id)?.name;
    followSceneList({
      projectId,
      revision,
      blocked: complete ? null : reason,
      // The version in the list is one that this tab has not opened, so nothing may replace it unseen.
      open: active ? { id: active.id, name: active.name, seen: isOtherInList ? null : active.updatedAt, data: open?.scene ?? active.data }
        : openName !== undefined && open?.id ? { id: open.id, name: openName, seen: null, data: open.scene } : null,
      keepAside: (entry) => {
        keepScenesHereOrOffer(projectId, [entry]);
        tellAboutScenesAside([entry]);
      },
      onChange: () => useEditorStore.setState({ cloudModified: true }),
    });
  }

  const { withoutRoom } = useScenesOnlyHereStore.getState();
  const newer = withoutRoom.length === 0 ? '' : `This browser holds other versions, with changes that the cloud does not have, of: ${quoteNames(withoutRoom)}. `
    + 'There is no room to keep them next to the cloud\'s. ';
  if (!complete) {
    showPersistentError(
      `${reason} ${newer}${items === null ? 'Saving stores only the open scene until then.' : 'The other scenes in the cloud stay as they are.'}`
      + (newer === '' ? '' : ' You can download those versions in the Scene Browser.'),
      { id: 'scenes-do-not-fit' },
    );
  } else if (isOtherInList) {
    showPersistentError(
      `${newer}The cloud's version is open. You cannot go to another scene before there is room, so that nothing is lost. `
      + 'In the Scene Browser you can download the browser\'s version, delete old checkpoints to free up space, and try again.',
      { id: 'scenes-do-not-fit' },
    );
  }
  if (complete && items === null && revision !== undefined) {
    tellAboutFirstSave(projectId, loadProjectScenes(projectId).scenes.filter(({ id, data }) => id !== active?.id && data !== null));
  }
  if (aside.length > 0) tellAboutScenesAside(aside);
  // Edits that were not saved the last time are still not saved.
  useEditorStore.setState({ cloudModified: complete ? hasUnsavedScenes(loaded) : items === null || withoutRoom.length > 0 });
}

/** Whether the browser's list, as it was just opened, differs from the cloud's: in content, names, order or start scene. */
function hasUnsavedScenes({ projectId, listed, contents }: LoadedProject): boolean {
  let scenes: SceneEntry[];
  try {
    ({ scenes } = loadProjectScenes(projectId));
  } catch (error) {
    // A damaged list, when a server from before has answered. Opening the set has gone on without it.
    console.error('[Scenes] The list of scenes could not be compared with the cloud\'s:', error);
    return false;
  }
  if (listed === null) return scenes.length > 1;
  return scenes.length !== listed.length || scenes.some(({ id, name, isStartScene, data }, index) => {
    const item = listed[index];
    // A version that nobody has loaded is another one than the browser's.
    const inCloud = item.version === null ? null : contents.get(item.version);
    return id !== item.id || cutName(name) !== item.name || isStartScene !== item.isStart || inCloud === undefined || !isSameScene(data, inCloud);
  });
}

/** Whether any version of this scene was in the cloud when this browser last saved or opened the project. */
export const isSceneInCloud = (projectId: string, sceneId: string): boolean => Object.hasOwn(readNote(projectId)?.versions ?? {}, sceneId);

/** Whether the project's open scene, as this browser last stored it, is one that the cloud lacks. */
export async function isOpenSceneOnlyHere(projectId: string): Promise<boolean> {
  try {
    const { scenes, activeSceneId } = loadProjectScenes(projectId);
    const open = scenes.find(({ id }) => id === activeSceneId);
    return Boolean(open?.data) && readNote(projectId)?.versions[open!.id] !== await sceneVersion(open!.data!);
  } catch (error) {
    console.error('[Scenes] Whether the open scene is in the cloud is not known:', error);
    return true;
  }
}

function tellAboutScenesAside(scenes: SceneEntry[]): void {
  showPersistentInfo(
    `This browser has other versions of scenes than the project: ${quoteNames(scenes)}. `
    + 'You find them in the Scene Browser, under "Only in this browser".',
    { id: 'scenes-only-here' },
  );
}

/** What the server has answered about the newest save. */
export interface NewestSave { revision: number; updatedAt: number }

/**
 * This tab's version of the project is based on another save now: its own, or one that the
 * author has decided to replace. The browser's list goes with it.
 * @param change What the save has to change in the list.
 */
export function rebaseOn({ projectId }: CloudSession, { revision, updatedAt }: NewestSave, change: (list: ProjectScenes) => ProjectScenes = (list) => list): void {
  const tab = sceneListTab(projectId);
  if (!session || session.projectId !== projectId) return;
  // A late answer. Another save is known already, and the list is based on that.
  if (revision < session.revision) return;
  session.revision = revision;
  session.updatedAt = updatedAt;
  session.savedElsewhere = false;
  if (!tab) return;
  tab.revision = revision;
  if (tab.blocked !== null) return;
  const store = (what: (list: ProjectScenes) => ProjectScenes) => withoutListCheck(() => {
    const list = loadProjectScenes(projectId);
    // Another tab has saved after this. The list is that tab's now, and this one is the older one.
    if ((list.basedOn ?? 0) > revision) return;
    saveOpenedProjectScenes({ ...what(list), basedOn: revision }, projectId);
  });
  try {
    store(change);
  } catch (error) {
    console.error('[Scenes] What was saved could not be stored in this browser:', error);
    try {
      // Without it, this tab would take its own save for another tab's.
      store((list) => list);
    } catch (again) {
      console.error('[Scenes] The browser\'s list of scenes could not be brought up to date:', again);
      tab.blocked = isQuotaError(again) ? NO_ROOM : CANNOT_OPEN_LIST;
    }
  }
}

/**
 * Keep a recovery copy apart, as one of the versions that only this browser has. For a copy
 * that is based on an older version of the project than the cloud's: restoring it would put
 * the old menus, and an old scene, in the place of newer ones.
 * @returns Whether anything of it was kept. `unreadable` for a copy that is still where it was.
 * @throws When the browser cannot store it. The copy is still where it was then, too.
 */
export function keepRecoveryCopyHere(projectId: string, { sceneJson, sceneName, savedAt }: { sceneJson: string; sceneName: string; savedAt: string }): 'kept' | 'nothing new' | 'unreadable' {
  let file: unknown;
  try {
    file = JSON.parse(sceneJson);
  } catch {
    return 'unreadable';
  }
  if (!isSceneFileEnvelope(file)) return 'unreadable';
  const { scene, shared } = splitProjectSet(file as unknown as SceneFileData);
  const { scenes } = withoutListCheck(() => loadProjectScenes(projectId));
  const id = readSceneId(file) ?? 'recovered';
  const known = scenes.find((entry) => entry.id === id);
  const isNew = canonical(known?.data) !== canonical(scene);
  if (isNew) {
    keepScenesHere(projectId, [{ id, name: known?.name ?? sceneName, isStartScene: false, data: scene, createdAt: savedAt, updatedAt: savedAt }]);
  }
  const hasOffers = keepSetForLater(projectId, shared);
  return isNew || hasOffers ? 'kept' : 'nothing new';
}
