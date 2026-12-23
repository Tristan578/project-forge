/**
 * The project's menus, HUDs and dialogue: one set for all its scenes (#10571).
 * See `specs/2026-12-23-project-game-ui.md`.
 *
 * The live stores hold the set. Every save writes all of it into the scene file, so that a
 * file is complete by itself, but loading a scene of the project does not read it back. The
 * set changes only when another project is opened, or when the author opens something that
 * has a set of its own and chooses what to do with it.
 */

import { listTrees, useDialogueStore, type DialogueTree } from '@/stores/dialogueStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import type { GameUIData, UIScreen } from '@/stores/uiBuilderTypes';
import { showPersistentInfo } from '@/lib/toast';
import { screensWithoutScene } from '@/lib/ui/screenScenes';
import { readDialogueFromSceneData, withDialogue } from './sceneDialogue';
import { readGameUiFromSceneData, withGameUi } from './sceneGameUi';
import {
  hasStoredProjectScenes, loadProjectScenes, saveOpenedProjectScenes, type ProjectScenes, type SceneEntry,
} from './sceneManager';
import { holdSceneMessages } from './sceneMessages';
import { readSceneId, splitProjectSet, type StoredProjectSet } from './sceneSetKeys';

type Trees = Record<string, DialogueTree>;

interface ProjectSet { ui: GameUIData; trees: Trees }

/** What to do with the set of a file or a checkpoint. */
export type SetChoice =
  /** Join it with the project's. Nothing is lost. */
  | 'both'
  /** Leave it out. */
  | 'project'
  /** Replace the project's with it. */
  | 'file';

/** What opening it did to the project's set. */
export interface SetOutcome {
  kind: 'unchanged' | 'joined' | 'replaced';
  /** Names of what was added. */
  added: string[];
  /** Names of what is now there twice, because the project's own version is different. */
  twice: string[];
}

const UNCHANGED: SetOutcome = { kind: 'unchanged', added: [], twice: [] };

// ---------------------------------------------------------------------------
// Reading and writing
// ---------------------------------------------------------------------------

/** The set in a parsed, untrusted scene file or scene list. */
const readSet = (source: unknown): ProjectSet => ({
  ui: readGameUiFromSceneData(source) ?? { version: 1, screens: [], globalTheme: null },
  trees: readDialogueFromSceneData(source),
});

const liveSet = (): ProjectSet => ({
  ui: useUIBuilderStore.getState().serialize(),
  trees: useDialogueStore.getState().dialogueTrees,
});

function applySet(set: ProjectSet, unsaved: boolean): void {
  useUIBuilderStore.getState().loadScreens(set.ui, unsaved);
  useDialogueStore.getState().loadTrees(set.trees, unsaved);
}

const storedSet = (set: ProjectSet): StoredProjectSet => splitProjectSet(withDialogue(withGameUi({}, set.ui), set.trees)).shared;

const isEmpty = ({ ui, trees }: ProjectSet) =>
  ui.screens.length === 0 && ui.globalTheme === null && Object.keys(trees).length === 0;

/** Remember the live set, to put it back exactly, with what can be undone. */
export function keepProjectSet(): () => void {
  const ui = useUIBuilderStore.getState();
  const dialogue = useDialogueStore.getState();
  return () => {
    useUIBuilderStore.setState(ui);
    useDialogueStore.setState(dialogue);
  };
}

// ---------------------------------------------------------------------------
// Joining
// ---------------------------------------------------------------------------

/** Text that is the same for the same content, whatever the order of the keys. */
const canonical = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => (
  typeof item === 'object' && item !== null && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
    : item));
// Neither the name nor the scenes make it another screen.
const screenContent = (screen: UIScreen) => canonical({ ...screen, id: '', name: '', sceneIds: null });
const treeContent = (tree: DialogueTree) => canonical({ ...tree, id: '', name: '' });
const newId = (prefix: string) => `${prefix}_${crypto.randomUUID()}`;

interface Join extends SetOutcome {
  set: ProjectSet;
  addedIds: string[];
  /** Trees that are in the set under another id than they had. */
  treeIds: ReadonlyMap<string, string>;
}

interface JoinOptions {
  /** The name of a second version. */
  rename: (name: string) => string;
  /** Show a screen that is in both also where the incoming one shows. */
  joinScenes?: boolean;
}

function joinSets(base: ProjectSet, incoming: ProjectSet, { rename, joinScenes = false }: JoinOptions): Join {
  const screens = [...base.ui.screens];
  const trees: Trees = { ...base.trees };
  const addedIds: string[] = [];
  const added: string[] = [];
  const twice: string[] = [];
  const treeIds = new Map<string, string>();

  for (const screen of incoming.ui.screens) {
    const sameId = screens.some(({ id }) => id === screen.id);
    if (!sameId) {
      screens.push(screen);
      added.push(screen.name);
      addedIds.push(screen.id);
      continue;
    }
    const content = screenContent(screen);
    const isSame = (other: UIScreen) => screenContent(other) === content;
    const own = screens.findIndex((other) => other.id === screen.id && isSame(other));
    // It can have been kept as a second version before.
    const same = own !== -1 ? own : screens.findIndex(isSame);
    if (same === -1) {
      const second = { ...screen, id: newId('screen'), name: rename(screen.name) };
      screens.push(second);
      twice.push(second.name);
      addedIds.push(second.id);
    } else if (joinScenes) {
      const { sceneIds } = screens[same];
      const both = sceneIds === null || screen.sceneIds === null ? null : [...new Set([...sceneIds, ...screen.sceneIds])];
      screens[same] = { ...screens[same], sceneIds: both };
    }
  }

  for (const tree of listTrees(incoming.trees)) {
    if (!Object.hasOwn(trees, tree.id)) {
      trees[tree.id] = tree;
      added.push(tree.name);
      addedIds.push(tree.id);
      continue;
    }
    const content = treeContent(tree);
    if (treeContent(trees[tree.id]) === content) continue;
    const same = listTrees(trees).find((other) => treeContent(other) === content);
    if (same) {
      treeIds.set(tree.id, same.id);
      continue;
    }
    const second = { ...tree, id: newId('tree'), name: rename(tree.name) };
    trees[second.id] = second;
    treeIds.set(tree.id, second.id);
    twice.push(second.name);
    addedIds.push(second.id);
  }

  return {
    set: { ui: { version: 1, screens, globalTheme: base.ui.globalTheme ?? incoming.ui.globalTheme }, trees },
    kind: 'joined', added, twice, addedIds, treeIds,
  };
}

const TREE_ID_FIELD = /^dialogue_?tree_?id$/i;
const QUOTED = /(["'`])([A-Za-z0-9_-]{1,64})\1/g;

/** A copy of `value` whose dialogue triggers and scripts use the trees' new ids. */
function withTreeIds<T>(value: T, ids: ReadonlyMap<string, string>): T {
  if (ids.size === 0) return value;
  return JSON.parse(JSON.stringify(value), (key, item: unknown) => {
    if (typeof item !== 'string') return item;
    if (TREE_ID_FIELD.test(key)) return ids.get(item) ?? item;
    if (key !== 'source') return item;
    return item.replace(QUOTED, (all, quote: string, id: string) => (ids.has(id) ? `${quote}${ids.get(id)}${quote}` : all));
  }) as T;
}

/** Show each screen that is not limited to scenes only in this one. */
const limitTo = (set: ProjectSet, sceneId: string): ProjectSet =>
  ({ ...set, ui: { ...set.ui, screens: set.ui.screens.map((screen) => ({ ...screen, sceneIds: screen.sceneIds ?? [sceneId] })) } });

/**
 * Join the sets that the scenes of an older list each had, into `base`. The game stays as it
 * was: a screen shows only in the scenes it was in.
 * @param options.baseScene The scene that `base` belonged to, when it is an older one too.
 * @param options.skip A scene whose set is left out.
 */
function joinSceneSets(
  base: ProjectSet,
  project: ProjectScenes,
  { baseScene, skip }: { baseScene?: string | undefined; skip?: SceneEntry | undefined } = {},
): Join & { project: ProjectScenes } {
  const several = project.scenes.length > 1;
  // The author's own choice of scenes stays a choice, even when it is all of them.
  const chosen = new Set(base.ui.screens.filter(({ sceneIds }) => sceneIds !== null).map(({ id }) => id));
  let set = several && baseScene !== undefined ? limitTo(base, baseScene) : base;
  const report = { added: [] as string[], twice: [] as string[], addedIds: [] as string[] };
  const scenes = project.scenes.map((entry) => {
    if (!entry.data) return entry;
    let { data } = entry;
    if (entry !== skip) {
      const own = readSet(data);
      for (const { id, sceneIds } of own.ui.screens) if (sceneIds !== null) chosen.add(id);
      const join = joinSets(set, several ? limitTo(own, entry.id) : own, { rename: (name) => `${name} (${entry.name})`, joinScenes: true });
      ({ set } = join);
      report.added.push(...join.added);
      report.twice.push(...join.twice);
      report.addedIds.push(...join.addedIds);
      data = withTreeIds(data, join.treeIds);
    }
    return { ...entry, data: splitProjectSet(data).scene };
  });
  const everywhere = (screen: UIScreen) => !chosen.has(screen.id) && project.scenes.every(({ id }) => screen.sceneIds?.includes(id));
  const screens = set.ui.screens.map((screen) => (everywhere(screen) ? { ...screen, sceneIds: null } : screen));
  set = { ...set, ui: { ...set.ui, screens } };
  return { set, kind: 'joined', treeIds: new Map(), ...report, project: { ...project, scenes } };
}

// ---------------------------------------------------------------------------
// Opening a project
// ---------------------------------------------------------------------------

interface OpenedProject {
  projectId: string;
  /** The project's scene as it is stored, parsed and untrusted. */
  sceneData: unknown;
  /** When it was stored. */
  savedAt?: string | undefined;
  setScenes: (scenes: Array<{ id: string; name: string; isStartScene: boolean }>, activeId: string | null) => void;
}

const sceneName = (sceneData: unknown): string => {
  const name = (sceneData as { metadata?: { name?: unknown } } | null)?.metadata?.name;
  return typeof name === 'string' && name.trim() !== '' ? name : 'Main';
};

/** The list with the scene that was opened as the active one. */
function withOpenScene(project: ProjectScenes, stored: boolean, fileId: string | null, sceneData: unknown): ProjectScenes {
  if (fileId === null || project.activeSceneId === fileId) return project;
  if (project.scenes.some(({ id }) => id === fileId)) return { ...project, activeSceneId: fileId };
  const [first] = project.scenes;
  const entry: SceneEntry = { ...first, id: fileId, name: sceneName(sceneData), data: null, isStartScene: !stored };
  // Made on another computer: here it is one more scene, or the first.
  return { ...project, activeSceneId: fileId, scenes: stored ? [...project.scenes, entry] : [entry] };
}

/** The set of a project whose old sets were joined, when the join is not in the cloud yet. */
function withUnsavedJoin(own: ProjectSet, shared: ProjectSet, joinedIds: ReadonlySet<string>, limitOwn: boolean): ProjectSet {
  const sharedScreens = new Map(shared.ui.screens.map((screen) => [screen.id, screen]));
  const screens = own.ui.screens.map((screen) => {
    const known = limitOwn ? sharedScreens.get(screen.id) : undefined;
    return known ? { ...screen, sceneIds: known.sceneIds } : screen;
  });
  const ownIds = new Set(screens.map(({ id }) => id));
  return {
    ui: { ...own.ui, screens: [...screens, ...shared.ui.screens.filter(({ id }) => joinedIds.has(id) && !ownIds.has(id))] },
    trees: {
      ...Object.fromEntries(listTrees(shared.trees).filter(({ id }) => joinedIds.has(id)).map((tree) => [tree.id, tree])),
      ...own.trees,
    },
  };
}

const quote = (names: string[]) => {
  const shown = [...new Set(names)].slice(0, 5).map((name) => `"${name.slice(0, 40)}"`);
  return shown.join(', ') + (new Set(names).size > shown.length ? ' and more' : '');
};

/**
 * Take over the set of a project that is being opened, and its list of scenes. The first
 * time, that also joins the sets that each of its scenes had before.
 *
 * Never throws. A scene list that cannot be read or written costs the list, not the set.
 */
export function openProjectSet({ projectId, sceneData, savedAt, setScenes }: OpenedProject): void {
  const fileId = readSceneId(sceneData);
  const { value, show } = holdSceneMessages(() => {
    const own = readSet(sceneData);
    try {
      const stored = hasStoredProjectScenes(projectId);
      const project = withOpenScene(loadProjectScenes(projectId), stored, fileId, sceneData);
      if (project.shared) {
        const joinedIds = new Set(project.joinedIds);
        const set = joinedIds.size > 0 || fileId === null
          ? withUnsavedJoin(own, readSet(project.shared), joinedIds, fileId === null) : own;
        return { own, set, project };
      }
      // Nothing is newer than the cloud's scene, so this is an old copy of the same one.
      const cloudIsNewest = savedAt !== undefined && project.scenes.every(({ updatedAt }) => Date.parse(updatedAt) <= Date.parse(savedAt));
      const skip = cloudIsNewest ? project.scenes.find(({ id }) => id === project.activeSceneId) : undefined;
      const join = joinSceneSets(own, project, { baseScene: fileId === null ? project.activeSceneId : undefined, skip });
      return { own, set: join.set, project: { ...join.project, joinedIds: join.addedIds }, join };
    } catch (error) {
      console.error('[Scenes] The scene list of this project could not be opened:', error);
      return { own, set: own, project: null };
    }
  });

  const { own, set, project, join } = value;
  applySet(own, false);
  if (canonical(set) !== canonical(own)) applySet(set, true);
  show();
  if (!project) return;
  try {
    saveOpenedProjectScenes({ ...project, shared: storedSet(set) }, projectId);
  } catch (error) {
    console.error('[Scenes] The scene list of this project could not be saved:', error);
  }
  setScenes(project.scenes.map(({ id, name, isStartScene }) => ({ id, name, isStartScene })), project.activeSceneId);
  if (join && join.added.length + join.twice.length > 0) {
    showPersistentInfo(
      'Menus, HUDs and conversations now belong to the whole project. '
      + (join.added.length > 0 ? `Added from your other scenes: ${quote(join.added)}. ` : '')
      + (join.twice.length > 0 ? `Different versions were found, and both are kept: ${quote(join.twice)}. ` : '')
      + 'Each screen still shows only in the scenes it was in. Change that under "Show in" in the UI Builder. Save the project to keep this.',
      { id: 'project-set-joined' },
    );
  }
}

/** The workspace without a project has no stored scene, so its set comes from its scene list. */
export function openLocalSet(): void {
  if (!isEmpty(liveSet())) return;
  try {
    if (!hasStoredProjectScenes(null)) return;
    const project = loadProjectScenes(null);
    const { value, show } = holdSceneMessages(() => (project.shared
      ? { set: readSet(project.shared), project }
      : joinSceneSets(readSet(null), project)));
    applySet(value.set, false);
    show();
    if (!project.shared) saveOpenedProjectScenes({ ...value.project, shared: storedSet(value.set) }, null);
  } catch (error) {
    console.error('[Scenes] The menus and dialogue of the last session could not be opened:', error);
  }
}

/** The project was saved to the cloud, with everything that opening it had joined. */
export function projectSetSaved(projectId: string): void {
  try {
    const project = loadProjectScenes(projectId);
    if (!project.joinedIds?.length) return;
    const { joinedIds: _saved, ...rest } = project;
    saveOpenedProjectScenes(rest, projectId);
  } catch (error) {
    console.error('[Scenes] The scene list of this project could not be updated:', error);
  }
}

// ---------------------------------------------------------------------------
// Opening something with a set of its own
// ---------------------------------------------------------------------------

/** The scene that is open, and all scenes of the project. */
export interface OpenScene { activeSceneId: string | null; scenes: ReadonlyArray<{ id: string }> }

interface Plan {
  /** Whether the author should be asked: it has something that the project has not. */
  differs: boolean;
  outcome: SetOutcome;
  /** Change the project's set. Call it once the scene has been accepted. */
  commit: () => void;
}

function planSet(incoming: ProjectSet, choice: SetChoice, source: string): Plan & { treeIds: ReadonlyMap<string, string> } {
  const live = liveSet();
  const none = { differs: false, outcome: UNCHANGED, commit: () => {}, treeIds: new Map<string, string>() };
  if (isEmpty(incoming)) return none;
  const all = [...incoming.ui.screens, ...listTrees(incoming.trees)].map(({ name }) => name);
  if (isEmpty(live)) {
    return { ...none, outcome: { ...UNCHANGED, kind: 'joined', added: all }, commit: () => applySet(incoming, false) };
  }
  const join = joinSets(live, incoming, { rename: (name) => `${name} (from the ${source})` });
  const { globalTheme } = incoming.ui;
  const otherTheme = globalTheme !== null && canonical(globalTheme) !== canonical(live.ui.globalTheme);
  const adds = join.addedIds.length > 0;
  if (!adds && !otherTheme) return none;
  if (choice === 'project') return { ...none, differs: true };
  if (choice === 'file') {
    return { ...none, differs: true, outcome: { kind: 'replaced', added: all, twice: [] }, commit: () => applySet(incoming, true) };
  }
  return {
    differs: true,
    outcome: adds ? { kind: 'joined', added: join.added, twice: join.twice } : UNCHANGED,
    commit: adds || live.ui.globalTheme === null ? () => applySet(join.set, true) : () => {},
    treeIds: join.treeIds,
  };
}

/** Screens of a file, set to scenes that this project has. */
function toProjectScenes(set: ProjectSet, fileId: string | null, { activeSceneId, scenes }: OpenScene): ProjectSet {
  const known = new Set(scenes.map(({ id }) => id));
  const here = activeSceneId === null ? [] : [activeSceneId];
  const screens = set.ui.screens.map((screen) => {
    if (screen.sceneIds === null) return screen;
    const ids = screen.sceneIds.filter((id) => known.has(id));
    // The file opens in the place of the open scene, so what showed in its scene shows here.
    const both = fileId !== null && screen.sceneIds.includes(fileId) ? [...new Set([...ids, ...here])] : ids;
    if (both.length > 0) return { ...screen, sceneIds: both };
    return { ...screen, sceneIds: here.length > 0 ? here : null };
  });
  return { ...set, ui: { ...set.ui, screens } };
}

/**
 * What opening a scene file does to the project's set.
 * @param json The file. Text that is no scene has no set, and the engine will refuse it.
 * @returns The plan, and the file to load: its dialogue triggers can need new ids.
 */
export function planFileSet(json: string, choice: SetChoice, open: OpenScene): Plan & { json: string } {
  let scene: unknown = null;
  try {
    scene = JSON.parse(json);
  } catch {
    // No set.
  }
  const { value, show } = holdSceneMessages(() => readSet(scene));
  const plan = planSet(toProjectScenes(value, readSceneId(scene), open), choice, 'file');
  return {
    ...plan,
    json: plan.treeIds.size > 0 ? JSON.stringify(withTreeIds(scene, plan.treeIds)) : json,
    commit: () => {
      plan.commit();
      show();
    },
  };
}

/** Replace the set with a file's, because the file is the project itself. Call it once the scene has been accepted. */
export function takeFileSet(json: string): void {
  let scene: unknown = null;
  try {
    scene = JSON.parse(json);
  } catch {
    // No set.
  }
  const { value, show } = holdSceneMessages(() => readSet(scene));
  applySet(value, false);
  show();
}

/**
 * What restoring a checkpoint does to the project's set.
 * @returns The plan, and the project to restore.
 */
export function planCheckpointSet(project: ProjectScenes, choice: SetChoice): Plan & { project: ProjectScenes } {
  const { value, show } = holdSceneMessages(() => (project.shared
    ? { set: readSet(project.shared), project }
    : joinSceneSets(readSet(null), project)));
  const plan = planSet(value.set, choice, 'checkpoint');
  return {
    ...plan,
    project: { ...value.project, scenes: withTreeIds(value.project.scenes, plan.treeIds) },
    commit: () => {
      plan.commit();
      show();
    },
  };
}

/** A copy of the project was opened that was made in another of its scenes. Make that one the open scene. */
export function adoptOpenScene(
  json: string,
  { projectId, activeSceneId, scenes, setScenes }: OpenScene & {
    projectId: string | null;
    scenes: Array<{ id: string; name: string; isStartScene: boolean }>;
    setScenes: OpenedProject['setScenes'];
  },
): void {
  try {
    const id = readSceneId(JSON.parse(json));
    if (id === null || id === activeSceneId || !scenes.some((scene) => scene.id === id)) return;
    saveOpenedProjectScenes({ ...loadProjectScenes(projectId), activeSceneId: id }, projectId);
    setScenes(scenes, id);
  } catch (error) {
    console.error('[Scenes] The open scene could not be marked in the scene list:', error);
  }
}

/** The list with the live set. */
export const withLiveSet = (project: ProjectScenes): ProjectScenes => ({ ...project, shared: storedSet(liveSet()) });

// ---------------------------------------------------------------------------
// Scenes that change
// ---------------------------------------------------------------------------

/** A scene was duplicated: the copy shows the same screens. Returns the list to save. */
export function showScreensInCopy(project: ProjectScenes, sceneId: string, copyId: string): ProjectScenes {
  useUIBuilderStore.getState().showInSceneCopy(sceneId, copyId);
  return withLiveSet(project);
}

/** What to say after a scene was deleted, when that leaves screens that show nowhere. */
export function describeScreensWithoutScene(deletedId: string, scenes: ReadonlyArray<{ id: string }>): string | null {
  const screens = useUIBuilderStore.getState().screens.filter(({ sceneIds }) => sceneIds?.includes(deletedId));
  const lost = screensWithoutScene(screens, new Set(scenes.map(({ id }) => id)));
  if (lost.length === 0) return null;
  return `${quote(lost.map(({ name }) => name))} showed only in the deleted scene and now show${lost.length === 1 ? 's' : ''} nowhere. `
    + 'Choose another scene under "Show in" in the UI Builder.';
}
