/**
 * The project's menus, HUDs and dialogue: one set for all its scenes (#10571).
 * See `specs/2026-12-23-project-game-ui.md`.
 *
 * The live stores hold the set. Every save writes all of it into the scene file, so that a
 * file is complete by itself, but loading a scene of the project does not read it back. The
 * set changes only when another project is opened, when its recovery copy is restored, or when
 * the author adds something: a file or checkpoint with a set of its own, or what scenes had
 * before the set belonged to the project.
 */

import { listTrees, useDialogueStore, type DialogueTree } from '@/stores/dialogueStore';
import { useEarlierSetsStore } from '@/stores/earlierSetsStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import type { GameUIData, UIScreen } from '@/stores/uiBuilderTypes';
import { showPersistentInfo } from '@/lib/toast';
import { screensWithoutScene, showsInScene } from '@/lib/ui/screenScenes';
import { canonical } from '@/lib/utils/canonicalJson';
import { nestsDeeperThan } from '@/lib/utils/nesting';
import { readDialogueFromSceneData, withDialogue } from './sceneDialogue';
import { readGameUiFromSceneData, withGameUi } from './sceneGameUi';
import {
  generateSceneId, hasStoredProjectScenes, loadProjectScenes, saveOpenedProjectScenes, withEarlierSets,
  type ProjectScenes, type SceneEntry, type SceneFileData,
} from './sceneManager';
import { withoutListCheck } from './sceneListTab';
import { holdSceneMessages } from './sceneMessages';
import { readSceneId, splitProjectSet, type EarlierSet, type StoredProjectSet } from './sceneSetKeys';
import { isSceneFileEnvelope } from './sceneValidation';

type Trees = Record<string, DialogueTree>;

interface ProjectSet { ui: GameUIData; trees: Trees }

/** What to do with a set that is not the project's. */
export type SetChoice =
  /** Add it to the project's. Nothing is lost. */
  | 'both'
  /** Leave it out. */
  | 'project'
  /** Replace the project's with it. */
  | 'incoming';

/** Where a set comes from that is not the project's. */
export type SetSource = 'file' | 'checkpoint' | 'recovery';

/** What opening it did to the project's set. */
export interface SetOutcome {
  kind: 'unchanged' | 'joined' | 'replaced';
  /** Names of what was added. */
  added: string[];
  /** Names of what is now there twice, because the project's own version is different. */
  twice: string[];
  /** Names of screens that the project had, and that now show in this scene, too. */
  shown: string[];
  /** Scripts name a conversation in a way that could not be changed to its second version. */
  checkScripts: boolean;
}

export const UNCHANGED: SetOutcome = { kind: 'unchanged', added: [], twice: [], shown: [], checkScripts: false };

/** The scene that is open, and all scenes of the project. */
export interface OpenScene { activeSceneId: string | null; scenes: ReadonlyArray<{ id: string }> }

type SetScenes = (scenes: Array<{ id: string; name: string; isStartScene: boolean }>, activeId: string | null) => void;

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

/** Add to the set as the author does: it is an edit, and what came before can still be undone. */
function applyEdit({ ui, trees }: ProjectSet): void {
  useUIBuilderStore.setState({ screens: ui.screens });
  useDialogueStore.setState({ dialogueTrees: trees });
}

const storedSet = (set: ProjectSet): StoredProjectSet => splitProjectSet(withDialogue(withGameUi({}, set.ui), set.trees)).shared;

/** The list with the live set. */
export const withLiveSet = (project: ProjectScenes): ProjectScenes => ({ ...project, shared: storedSet(liveSet()) });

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

/** Whether the author has changed the set since the project was opened, saved or not. */
export const isSetEditedSinceOpen = (): boolean =>
  useUIBuilderStore.getState().editedSinceOpen() || useDialogueStore.getState().editedSinceOpen();

// ---------------------------------------------------------------------------
// Keeping both
// ---------------------------------------------------------------------------

// Neither the name nor the scenes make it another screen.
const screenContent = (screen: UIScreen) => canonical({ ...screen, id: '', name: '', sceneIds: null, standsFor: undefined });
const treeContent = (tree: DialogueTree) => canonical({ ...tree, id: '', name: '' });
const newId = (prefix: string) => `${prefix}_${crypto.randomUUID()}`;

interface Merge {
  set: ProjectSet;
  added: string[];
  twice: string[];
  shown: string[];
  /** Whether a second version shows in a scene where the first one shows, too. */
  overlaps: boolean;
  /** Trees that are in the set under another id than they had. */
  treeIds: ReadonlyMap<string, string>;
  /** What `base` did not have, as it came. */
  missing: ProjectSet;
  /** What came in, as it is in the set now: its new screens, and all its trees. */
  joined: ProjectSet;
}

interface MergeOptions {
  /** The name of a second version. */
  rename: (name: string) => string;
  /** The scenes whose scripts should get this second version instead of the first. */
  standsIn: (screen: UIScreen) => ReadonlyArray<string | null>;
  /** Scenes that are opened with the incoming set. A screen that both have goes on showing there. */
  showIn: ReadonlyArray<string>;
}

const shareScene = (a: UIScreen, b: UIScreen) => a.sceneIds === null || b.sceneIds === null || a.sceneIds.some((id) => b.sceneIds!.includes(id));

/** Add what `base` does not have, or has another version of. Each item is written as text once. */
function mergeSets(base: ProjectSet, incoming: ProjectSet, { rename, standsIn, showIn }: MergeOptions): Merge {
  const added: string[] = [];
  const twice: string[] = [];
  const shown: string[] = [];
  let overlaps = false;
  const missing: ProjectSet = { ui: { ...incoming.ui, screens: [] }, trees: {} };

  const byId = new Map(base.ui.screens.map((screen) => [screen.id, screen]));
  // A second version that was kept before has other ids in its buttons than it came with.
  const firstIds = new Map(base.ui.screens.flatMap(({ id, standsFor }) => (standsFor?.[0] ? [[id, standsFor[0].id] as const] : [])));
  const asItCame = firstIds.size > 0 ? withScreenIds(base.ui.screens, firstIds) : [];
  const idOfContent = new Map([...asItCame, ...base.ui.screens].map((screen) => [screenContent(screen), screen.id]));
  const moreScenes = new Map<string, string[]>();
  const screenIds = new Map<string, string>();
  const seconds: UIScreen[] = [];
  for (const screen of incoming.ui.screens) {
    const first = byId.get(screen.id);
    if (!first) {
      seconds.push(screen);
      added.push(screen.name);
      missing.ui.screens.push(screen);
      continue;
    }
    const content = screenContent(screen);
    // The project has it, perhaps as the second version that it was kept as before.
    const own = screenContent(first) === content ? first : byId.get(idOfContent.get(content) ?? '');
    if (own) {
      const more = showIn.filter((id) => showsInScene(screen, id) && !showsInScene(own, id));
      if (more.length > 0) {
        moreScenes.set(own.id, more);
        shown.push(own.name);
      }
      continue;
    }
    const id = newId('screen');
    screenIds.set(screen.id, id);
    const standsFor = standsIn(screen).map((sceneId) => ({ sceneId, id: screen.id, name: screen.name }));
    seconds.push({ ...screen, id, name: rename(screen.name), standsFor: [...(screen.standsFor ?? []), ...standsFor] });
    twice.push(rename(screen.name));
    missing.ui.screens.push(screen);
    overlaps ||= shareScene(first, screen);
  }
  const newScreens = screenIds.size > 0 ? withScreenIds(seconds, screenIds) : seconds;
  const screens = [
    ...base.ui.screens.map((screen) => (moreScenes.has(screen.id) ? { ...screen, sceneIds: [...(screen.sceneIds ?? []), ...moreScenes.get(screen.id)!] } : screen)),
    ...newScreens,
  ];

  const trees: Trees = { ...base.trees };
  const treeIds = new Map<string, string>();
  const ownTrees = new Map(listTrees(trees).map((tree) => [treeContent(tree), tree.id]));
  for (const tree of listTrees(incoming.trees)) {
    if (!Object.hasOwn(trees, tree.id)) {
      trees[tree.id] = missing.trees[tree.id] = tree;
      added.push(tree.name);
      continue;
    }
    const content = treeContent(tree);
    if (treeContent(trees[tree.id]) === content) continue;
    const kept = ownTrees.get(content);
    if (kept !== undefined) {
      treeIds.set(tree.id, kept);
      continue;
    }
    const id = newId('tree');
    trees[id] = { ...tree, id, name: rename(tree.name) };
    missing.trees[tree.id] = tree;
    treeIds.set(tree.id, id);
    twice.push(rename(tree.name));
  }
  const joinedTrees = Object.fromEntries(listTrees(incoming.trees).map(({ id }) => {
    const now = treeIds.get(id) ?? id;
    return [now, trees[now]];
  }));
  return {
    set: { ui: { version: 1, screens, globalTheme: base.ui.globalTheme ?? incoming.ui.globalTheme }, trees },
    added, twice, shown, overlaps, treeIds, missing, joined: { ui: { ...incoming.ui, screens: newScreens }, trees: joinedTrees },
  };
}

/** The buttons of these screens open the versions that came with them. */
const withScreenIds = (screens: UIScreen[], ids: ReadonlyMap<string, string>): UIScreen[] =>
  JSON.parse(JSON.stringify(screens), (key, item: unknown) => (key === 'screenId' && typeof item === 'string' ? ids.get(item) ?? item : item)) as UIScreen[];

const TREE_ID_FIELD = /^dialogue_?tree_?id$/i;
/** Ids that the editor makes. Nothing else in a script looks like one. */
const MADE_ID = /^tree_[A-Za-z0-9_-]{8,}$/;
const QUOTED = /(forge\.dialogue\.\w+\(\s*)?(["'`])([A-Za-z0-9_-]{1,64})\2/g;

/**
 * A copy of `value` whose dialogue triggers and scripts use the trees' new ids. An id that
 * could be any other word is changed only where a script hands it to `forge.dialogue`.
 */
function withTreeIds<T>(value: T, ids: ReadonlyMap<string, string>): { value: T; checkScripts: boolean } {
  if (ids.size === 0) return { value, checkScripts: false };
  let checkScripts = false;
  const changed = JSON.parse(JSON.stringify(value), (key, item: unknown) => {
    if (typeof item !== 'string') return item;
    if (TREE_ID_FIELD.test(key)) return ids.get(item) ?? item;
    if (key !== 'source') return item;
    return item.replace(QUOTED, (all, call: string | undefined, quote: string, id: string) => {
      const next = ids.get(id);
      if (next === undefined) return all;
      if (call !== undefined || MADE_ID.test(id)) return `${call ?? ''}${quote}${next}${quote}`;
      checkScripts = true;
      return all;
    });
  }) as T;
  return { value: changed, checkScripts };
}

const quote = (names: string[]) => {
  const different = [...new Set(names)];
  const shown = different.slice(0, 5).map((name) => `"${name.slice(0, 40)}"`);
  return shown.join(', ') + (different.length > shown.length ? ` and ${different.length - shown.length} more` : '');
};

const CHECK_SCRIPTS = 'Check the scripts of this scene: some name a conversation that is now there twice, and may start the first version.';

// ---------------------------------------------------------------------------
// Opening a project
// ---------------------------------------------------------------------------

const metadataName = (scene: unknown): string | null => {
  const name = (scene as { metadata?: { name?: unknown } } | null)?.metadata?.name;
  return typeof name === 'string' && name.trim() !== '' ? name : null;
};

/** The name that the engine gives to a scene without one. It says nothing about which scene it is. */
const DEFAULT_NAME = 'Untitled';

/** The scene in the list that this file without an id is, or `undefined` when that is not certain. */
function findScene({ scenes, activeSceneId }: ProjectScenes, content: unknown): SceneEntry | undefined {
  // The only scene, and it was never stored: there is nothing it could be taken for wrongly.
  if (scenes.length === 1 && scenes[0].data === null) return scenes[0];
  const active = scenes.find(({ id }) => id === activeSceneId);
  const entities = (scene: unknown) => (scene as { entities?: unknown[] } | null)?.entities ?? [];
  const text = canonical(content);
  const same = scenes.filter(({ data }) => canonical(data) === text);
  if (same.length > 0) return active && same.includes(active) ? active : same[0];
  const objects = canonical(entities(content));
  const isEmptyFile = entities(content).length === 0;
  // An empty scene has nothing but its name to know it by, and little to lose.
  const found = scenes.filter(({ data }) => data !== null && canonical(entities(data)) === objects
    && (!isEmptyFile || metadataName(data) === metadataName(content)));
  if (found.length === 1) return found[0];
  // A name alone can belong to another scene, whose content the next switch would write over.
  // The scene that was open last is the one that was saved last.
  const name = metadataName(content);
  if (name === null || name === DEFAULT_NAME) return undefined;
  const named = scenes.filter((entry) => entry.name === name || metadataName(entry.data) === name);
  return named.length === 1 && named[0] === active ? active : undefined;
}

/**
 * The list with the scene that was opened as the active one. A scene that the list does not
 * have for certain becomes one more: taking it for another would write over that one later.
 * @param from Added to its name when the list has a scene of that name, to tell them apart.
 */
function withOpenScene(project: ProjectScenes, stored: boolean, sceneData: unknown, from: string): ProjectScenes {
  const fileId = readSceneId(sceneData);
  // Stored with the entry, so that the same file is recognised the next time.
  const content = isSceneFileEnvelope(sceneData) ? splitProjectSet(sceneData as unknown as SceneFileData).scene : null;
  const known = fileId !== null ? project.scenes.find(({ id }) => id === fileId) : findScene(project, content ?? sceneData);
  if (known) return { ...project, activeSceneId: known.id };
  if (!stored && fileId === null) return project;
  const now = new Date().toISOString();
  const taken = new Set(stored ? project.scenes.map(({ name }) => name) : []);
  const base = metadataName(sceneData) ?? 'Main';
  let name = base;
  for (let n = 1; taken.has(name); n += 1) name = `${base} (${from}${n > 1 ? ` ${n}` : ''})`;
  const entry: SceneEntry = { id: fileId ?? generateSceneId(), name, data: content, isStartScene: !stored, createdAt: now, updatedAt: now };
  return { ...project, activeSceneId: entry.id, scenes: stored ? [...project.scenes, entry] : [entry] };
}

/** Two entries of the list can look like the same scene now. Say so, before the author deletes the wrong one. */
function tellAboutAddedScene(before: ProjectScenes, after: ProjectScenes, sceneData: unknown): void {
  if (readSceneId(sceneData) !== null || after.scenes.length <= before.scenes.length) return;
  showPersistentInfo(
    `It is not certain which of your scenes was opened, so it was added to the list as ${quote([after.scenes[after.scenes.length - 1].name])}. `
    + 'Compare it with the others before you delete one.',
    { id: 'scene-added' },
  );
}

/** Show the list, and offer what its scenes had of their own. */
function showList(project: ProjectScenes, setScenes: SetScenes): void {
  setScenes(project.scenes.map(({ id, name, isStartScene }) => ({ id, name, isStartScene })), project.activeSceneId);
  useEarlierSetsStore.setState({ sets: project.earlierSets ?? [], hidden: project.earlierHidden ?? false });
}

interface OpenedProject {
  projectId: string;
  /** The project's scene as it is stored, parsed and untrusted. Its set is the project's. */
  sceneData: unknown;
  setScenes: SetScenes;
}

/**
 * Take over the set of a project that is being opened, and its list of scenes. Nothing is
 * added to the set: what scenes in this browser had of their own is only offered.
 *
 * Never throws. A scene list that cannot be read or written costs the list, not the set.
 */
export function openProjectSet({ projectId, sceneData, setScenes }: OpenedProject): void {
  const { value: own, show } = holdSceneMessages(() => readSet(sceneData));
  applySet(own, false);
  show();
  useEarlierSetsStore.setState({ sets: [], hidden: false });
  let project: ProjectScenes;
  try {
    const stored = hasStoredProjectScenes(projectId);
    // Before the open scene is looked for, because its content is compared without the sets.
    const before = withEarlierSets(loadProjectScenes(projectId));
    const list = withOpenScene(before, stored, sceneData, 'from the cloud');
    tellAboutAddedScene(before, list, sceneData);
    const { project: opened, unreadable } = withoutWhatIsSaved(list);
    project = withLiveSet(opened);
    if (unreadable.length > 0) {
      showPersistentInfo(
        `Some menus or conversations that scenes in this browser had of their own cannot be read, so they are not offered: ${quote(unreadable)}.`,
        { id: 'earlier-sets-unreadable' },
      );
    }
  } catch (error) {
    console.error('[Scenes] The scene list of this project could not be opened:', error);
    return;
  }
  try {
    saveOpenedProjectScenes(project, projectId);
  } catch (error) {
    console.error('[Scenes] The scene list of this project could not be saved:', error);
  }
  showList(project, setScenes);
  const offers = offeredSets(project);
  if (offers.length > 0 && !project.earlierHidden) {
    showPersistentInfo(
      `Scenes in this browser still have menus or conversations of their own: ${quote(offers.flatMap(({ names }) => names))}. `
      + 'You can add them to the project in the UI Builder or the Dialogue Editor.',
      { id: 'earlier-sets' },
    );
  }
}

/** Open the workspace without a project. It has no stored scene, so its set comes from its scene list. */
export function openLocalSet(setScenes: SetScenes): void {
  let project: ProjectScenes | null = null;
  try {
    if (hasStoredProjectScenes(null)) project = withEarlierSets(loadProjectScenes(null));
  } catch (error) {
    console.error('[Scenes] The menus and dialogue of the last session could not be opened:', error);
  }
  const { value, show } = holdSceneMessages(() => readSet(project?.shared ?? null));
  applySet(value, false);
  show();
  if (project) showList(project, setScenes);
}

/** A copy of the project was opened that can be another of its scenes. Make that one the open scene. */
export function adoptOpenScene(json: string, projectId: string | null, setScenes: SetScenes): void {
  try {
    const before = withEarlierSets(loadProjectScenes(projectId));
    const sceneData: unknown = JSON.parse(json);
    const list = withOpenScene(before, hasStoredProjectScenes(projectId), sceneData, 'recovered');
    // It goes on with the project's version, as the scene that a project is opened in does.
    const project = list.earlierSets ? {
      ...list, earlierSets: list.earlierSets.map((earlier) => (earlier.sceneId === list.activeSceneId ? { ...earlier, opened: true } : earlier)),
    } : list;
    saveOpenedProjectScenes(project, projectId);
    tellAboutAddedScene(before, project, sceneData);
    showList(project, setScenes);
  } catch (error) {
    console.error('[Scenes] The open scene could not be marked in the scene list:', error);
  }
}

// ---------------------------------------------------------------------------
// What scenes had of their own
// ---------------------------------------------------------------------------

/** The offers are worked out again after every edit, so what was read is kept. */
const readSets = new WeakMap<EarlierSet, { value: ProjectSet; hasProblems: boolean; keys: string[] }>();

/** What a scene had, without messages about it. `keys` tells whether two scenes had the same screen. */
function readQuietly(earlier: EarlierSet) {
  const known = readSets.get(earlier);
  if (known) return known;
  const { value, hasProblems } = holdSceneMessages(() => readSet(earlier));
  const read = { value, hasProblems, keys: value.ui.screens.map((screen) => `${screen.id}\n${screenContent(screen)}`) };
  readSets.set(earlier, read);
  return read;
}

/** Scenes that go on with the project's version: the one it was opened in, and the one that is in the engine now. */
const scenesWithProjectSet = (all: EarlierSet[], activeSceneId: string | null) =>
  new Set([activeSceneId, ...all.flatMap(({ sceneId, opened }) => (opened ? [sceneId] : []))]);

/**
 * What adding these does to the project's set. A screen shows only in the scenes that had it,
 * or in every scene when its own was deleted, because it would show nowhere otherwise.
 */
function mergeEarlier(earlier: EarlierSet, all: EarlierSet[], { activeSceneId, scenes }: OpenScene): Merge {
  const known = new Set(scenes.map(({ id }) => id));
  const { value: { ui, trees }, keys } = readQuietly(earlier);
  const scenesOf = new Map(keys.map((key) => [key, new Set<string>()]));
  for (const other of [earlier, ...all]) {
    if (known.has(other.sceneId)) for (const key of readQuietly(other).keys) scenesOf.get(key)?.add(other.sceneId);
  }
  // Its screens say themselves where they show.
  if (earlier.ofProject) {
    return mergeSets(liveSet(), { ui, trees }, { rename: (name) => `${name} (your earlier version)`, standsIn: () => [], showIn: [] });
  }
  const isGone = !known.has(earlier.sceneId);
  const unchanged = scenesWithProjectSet(all, activeSceneId);
  const screens = ui.screens.map((screen, index) => ({ ...screen, sceneIds: isGone ? null : [...scenesOf.get(keys[index])!] }));
  return mergeSets(liveSet(), { ui: { ...ui, screens }, trees }, {
    rename: (name) => `${name} (${earlier.sceneName})`,
    standsIn: ({ sceneIds }) => (sceneIds ?? []).filter((id) => !unchanged.has(id)),
    showIn: isGone ? [] : [earlier.sceneId],
  });
}

export interface EarlierOffer {
  sceneId: string;
  sceneName: string;
  names: string[];
  /** Whether a screen would show on top of the project's version of it. */
  overlaps: boolean;
  /** Whether the project does not have the scene, or no longer. */
  isGone: boolean;
  /** Whether it is an earlier version of the whole project's set, and not of one scene. */
  ofProject: boolean;
}

/** What the project does not have of the sets that scenes had, by scene. */
export function offeredSets(open: OpenScene): EarlierOffer[] {
  const { sets } = useEarlierSetsStore.getState();
  return sets.flatMap((earlier) => {
    if (earlier.added) return [];
    const { added, twice, overlaps } = mergeEarlier(earlier, sets, open);
    const names = [...added, ...twice];
    return names.length === 0 ? [] : [{
      sceneId: earlier.sceneId, sceneName: earlier.sceneName, names, overlaps,
      isGone: !earlier.ofProject && !open.scenes.some(({ id }) => id === earlier.sceneId),
      ofProject: earlier.ofProject ?? false,
    }];
  });
}

/**
 * When a project opens: keep only what the cloud's version does not have. What was added and
 * never saved is offered again. What cannot be read stays as it is, and is reported once.
 */
function withoutWhatIsSaved(project: ProjectScenes): { project: ProjectScenes; unreadable: string[] } {
  if (!project.earlierSets) return { project, unreadable: [] };
  const unreadable: string[] = [];
  const live = liveSet();
  const earlierSets = project.earlierSets.flatMap((stored): EarlierSet[] => {
    const { added: _added, ...earlier } = stored;
    if (earlier.sceneId === project.activeSceneId) earlier.opened = true;
    const { value, hasProblems } = readQuietly(earlier);
    if (hasProblems) {
      if (!earlier.reported) unreadable.push(earlier.sceneName);
      return [{ ...earlier, reported: true }];
    }
    const { missing, treeIds } = mergeSets(live, value, { rename: (name) => name, standsIn: () => [], showIn: [] });
    // The scene still uses the old id of these.
    for (const id of treeIds.keys()) missing.trees[id] = value.trees[id];
    const { globalTheme } = missing.ui;
    if (globalTheme !== null && canonical(globalTheme) === canonical(live.ui.globalTheme)) missing.ui.globalTheme = null;
    return isEmpty(missing) ? [] : [{ sceneId: earlier.sceneId, sceneName: earlier.sceneName, ...(earlier.opened ? { opened: true } : {}), ...(earlier.ofProject ? { ofProject: true } : {}), ...storedSet(missing) }];
  });
  return { project: { ...project, earlierSets }, unreadable };
}

/** Change the stored list, and what is offered. */
function updateList(projectId: string | null, change: (project: ProjectScenes) => ProjectScenes): void {
  const project = change(loadProjectScenes(projectId));
  saveOpenedProjectScenes(project, projectId);
  useEarlierSetsStore.setState({ sets: project.earlierSets ?? [], hidden: project.earlierHidden ?? false });
}

/**
 * Add what this scene had to the project, as "Keep both" does for a file.
 *
 * It is an unsaved edit, so in a project the copy stays in this browser until
 * `rememberAddedSets` says that the cloud has it. It stays as it is in the set now: the
 * scene uses the new ids of its conversations from here on.
 * @throws When the scene list cannot be stored. Nothing is added then.
 */
export function addEarlierSet(sceneId: string, projectId: string | null): SetOutcome {
  const putBack = keepProjectSet();
  const outcome: SetOutcome = { ...UNCHANGED, added: [], twice: [], shown: [] };
  try {
    updateList(projectId, (list) => {
      let project = list;
      let earlierSets = list.earlierSets ?? [];
      const unchanged = scenesWithProjectSet(earlierSets, list.activeSceneId);
      for (const earlier of list.earlierSets ?? []) {
        if (earlier.sceneId !== sceneId || earlier.added) continue;
        const { set, added, twice, shown, treeIds, joined } = mergeEarlier(earlier, earlierSets, list);
        const { globalTheme } = useUIBuilderStore.getState();
        applyEdit(set);
        if (globalTheme === null && set.ui.globalTheme !== null) useUIBuilderStore.setState({ globalTheme: set.ui.globalTheme });
        outcome.kind = 'joined';
        outcome.added.push(...added);
        outcome.twice.push(...twice);
        outcome.shown.push(...shown);
        const { trees } = readQuietly(earlier).value;
        earlierSets = earlierSets.flatMap((other): EarlierSet[] => {
          const read = readQuietly(other);
          // Another scene that had the same conversation uses it under its new id, too.
          const ids = other === earlier ? treeIds : new Map([...treeIds].filter(([id]) =>
            Object.hasOwn(read.value.trees, id) && canonical(read.value.trees[id]) === canonical(trees[id])));
          if (ids.size > 0 && !unchanged.has(other.sceneId)) {
            project = {
              ...project,
              scenes: project.scenes.map((entry) => {
                if (entry.id !== other.sceneId || !entry.data) return entry;
                const { value, checkScripts } = withTreeIds(entry.data, ids);
                outcome.checkScripts ||= checkScripts;
                return { ...entry, data: value };
              }),
            };
          }
          if (other === earlier) {
            return projectId === null ? [] : [{ sceneId, sceneName: earlier.sceneName, ...(earlier.opened ? { opened: true } : {}), ...(earlier.ofProject ? { ofProject: true } : {}), added: true, ...storedSet(joined) }];
          }
          // A copy that cannot be read completely stays as it is.
          if (ids.size === 0 || unchanged.has(other.sceneId) || read.hasProblems) return [other];
          // So does its copy, or adding it after a closed tab would give the conversation a third id.
          const now = listTrees(read.value.trees).map((tree) => set.trees[ids.get(tree.id) ?? ''] ?? tree);
          return [{ ...other, ...storedSet({ ...read.value, trees: Object.fromEntries(now.map((tree) => [tree.id, tree])) }) }];
        });
      }
      return withLiveSet({ ...project, earlierSets });
    });
  } catch (error) {
    putBack();
    throw error;
  }
  return outcome;
}

/**
 * Call it when the project is exported for a cloud save.
 * @returns What to call when the cloud has stored that save: only then can the browser forget
 *   what the author had added until the export.
 */
export function rememberAddedSets(projectId: string): () => void {
  const saved = new Set(useEarlierSetsStore.getState().sets.filter(({ added }) => added).map(canonical));
  if (saved.size === 0) return () => {};
  return () => {
    // Another project can be open by now. Opening this one again sorts it out.
    if (!useEarlierSetsStore.getState().sets.some((earlier) => saved.has(canonical(earlier)))) return;
    try {
      updateList(projectId, (project) => ({ ...project, earlierSets: (project.earlierSets ?? []).filter((earlier) => !saved.has(canonical(earlier))) }));
    } catch (error) {
      // Opening the project does it, too.
      console.error('[Scenes] The copies of menus that are in the cloud now could not be removed:', error);
    }
  };
}

/** Hide the offer in this project, or show it again. What it offers stays stored. */
export function hideEarlierSets(hidden: boolean, projectId: string | null): void {
  updateList(projectId, (project) => ({ ...project, earlierHidden: hidden }));
}

// ---------------------------------------------------------------------------
// Opening something with a set of its own
// ---------------------------------------------------------------------------

interface Plan {
  /** Whether the author should be asked. */
  differs: boolean;
  /** What "Keep both" would add, for the question. */
  names: string[];
  /** Whether that leaves two versions of a screen that show in the same place. */
  overlaps: boolean;
  /** Whether it has another theme. "Keep both" keeps the project's. */
  otherTheme: boolean;
  outcome: SetOutcome;
  /** Change the project's set. Call it once the scene has been accepted. */
  commit: () => void;
}

const SECOND: Record<SetSource, string> = { file: '(from the file)', checkpoint: '(from the checkpoint)', recovery: '(recovered)' };

function planSet(
  incoming: ProjectSet, choice: SetChoice, source: SetSource, sceneIds: ReadonlyArray<string | null>,
): Plan & { treeIds: ReadonlyMap<string, string> } {
  const live = liveSet();
  const none = {
    differs: false, names: [], overlaps: false, otherTheme: false, outcome: UNCHANGED, commit: () => {}, treeIds: new Map<string, string>(),
  };
  // A file without any was made without thinking of them. A checkpoint is the project as it was.
  if (isEmpty(incoming) && (source === 'file' || isEmpty(live))) return none;
  const all = [...incoming.ui.screens, ...listTrees(incoming.trees)].map(({ name }) => name);
  if (isEmpty(live)) {
    if (choice === 'project') return none;
    return { ...none, outcome: { ...UNCHANGED, kind: 'joined', added: all }, commit: () => applySet(incoming, source !== 'file') };
  }
  const same = canonical([incoming.ui.screens, incoming.ui.globalTheme, incoming.trees]) === canonical([live.ui.screens, live.ui.globalTheme, live.trees]);
  if (same) return none;
  const merge = mergeSets(live, incoming, {
    rename: (name) => `${name} ${SECOND[source]}`,
    standsIn: () => sceneIds,
    showIn: source === 'file' ? sceneIds.filter((id) => id !== null) : [],
  });
  const names = [...merge.added, ...merge.twice];
  const { globalTheme } = incoming.ui;
  const otherTheme = globalTheme !== null && canonical(globalTheme) !== canonical(live.ui.globalTheme);
  const question = {
    // An older copy of a file is not worth a question when the project has all of it.
    differs: source !== 'file' || names.length > 0 || otherTheme,
    names, otherTheme, overlaps: merge.overlaps,
  };
  if (choice === 'project') return { ...none, ...question };
  if (choice === 'incoming') {
    return { ...none, ...question, outcome: { ...UNCHANGED, kind: 'replaced', added: all }, commit: () => applySet(incoming, true) };
  }
  if (names.length === 0 && merge.shown.length === 0) return { ...none, ...question, treeIds: merge.treeIds };
  return {
    ...question,
    outcome: { ...UNCHANGED, kind: 'joined', added: merge.added, twice: merge.twice, shown: merge.shown },
    commit: () => {
      applyEdit(merge.set);
      if (live.ui.globalTheme === null && globalTheme !== null) useUIBuilderStore.setState({ globalTheme });
    },
    treeIds: merge.treeIds,
  };
}

/** Screens of a file, set to scenes that this project has. */
function toProjectScenes(set: ProjectSet, fileId: string | null, { activeSceneId, scenes }: OpenScene): ProjectSet {
  const known = new Set(scenes.map(({ id }) => id));
  const here = activeSceneId === null ? [] : [activeSceneId];
  // Which screen stands for another decides what the project's own scripts reach. So a file
  // can only repeat what the project has already, as its own backup does.
  const own = new Map(liveSet().ui.screens.map(({ id, standsFor }) => [id, new Set((standsFor ?? []).map(canonical))]));
  const screens = set.ui.screens.map(({ standsFor, ...rest }) => {
    const kept = standsFor?.filter((first) => own.get(rest.id)?.has(canonical(first))) ?? [];
    const screen: UIScreen = kept.length > 0 ? { ...rest, standsFor: kept } : rest;
    if (screen.sceneIds === null) return screen;
    const ids = screen.sceneIds.filter((id) => known.has(id));
    // The file opens in the place of the open scene, so what showed in its scene shows here.
    const both = fileId !== null && screen.sceneIds.includes(fileId) ? [...new Set([...ids, ...here])] : ids;
    if (both.length > 0) return { ...screen, sceneIds: both };
    return { ...screen, sceneIds: here.length > 0 ? here : null };
  });
  return { ...set, ui: { ...set.ui, screens } };
}

/** The engine refuses a scene that nests deeper than this, and copying it here could overflow the stack. */
export const MAX_FILE_DEPTH = 128;

/**
 * What opening a scene file does to the project's set.
 * @returns The plan, and the file to load, because its dialogue triggers can need new ids.
 *   `null` when the file is no scene, or cannot be read without risk.
 */
export function planFileSet(
  json: string, choice: SetChoice, open: OpenScene, source: 'file' | 'recovery' = 'file',
): (Plan & { json: string }) | null {
  let scene: unknown;
  try {
    scene = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof scene !== 'object' || scene === null || nestsDeeperThan(scene, MAX_FILE_DEPTH)) return null;
  const { value, show } = holdSceneMessages(() => readSet(scene));
  // A recovery copy is of this project, so its scenes are right.
  const incoming = source === 'recovery' ? value : toProjectScenes(value, readSceneId(scene), open);
  const sceneId = source === 'recovery' ? readSceneId(scene) ?? open.activeSceneId : open.activeSceneId;
  const { treeIds, ...plan } = planSet(incoming, choice, source, [sceneId]);
  const { value: file, checkScripts } = withTreeIds(scene, treeIds);
  return {
    ...plan,
    outcome: { ...plan.outcome, checkScripts },
    json: treeIds.size > 0 ? JSON.stringify(file) : json,
    commit: () => {
      plan.commit();
      show();
      if (checkScripts) showPersistentInfo(CHECK_SCRIPTS, { id: 'check-scripts' });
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
export function planCheckpointSet(checkpoint: ProjectScenes, choice: SetChoice): Plan & { project: ProjectScenes } {
  const active = checkpoint.scenes.find(({ id }) => id === checkpoint.activeSceneId);
  const project = withEarlierSets(checkpoint);
  // One from before has a set in each scene. The one of its open scene was on screen.
  const source = checkpoint.shared ?? active?.data;
  const { value: incoming, show } = holdSceneMessages(() => readSet(source));
  const inScenes = checkpoint.shared ? project.scenes : project.scenes.filter((entry) => entry.id === active?.id);
  const { treeIds, ...plan } = !checkpoint.shared && isEmpty(incoming)
    ? planSet(liveSet(), 'project', 'checkpoint', [])
    : planSet(incoming, choice, 'checkpoint', inScenes.map(({ id }) => id));
  const changed = withTreeIds(inScenes, treeIds);
  const byId = new Map(changed.value.map((entry) => [entry.id, entry]));
  return {
    ...plan,
    outcome: { ...plan.outcome, checkScripts: changed.checkScripts },
    project: { ...project, scenes: project.scenes.map((entry) => byId.get(entry.id) ?? entry) },
    commit: () => {
      plan.commit();
      show();
      if (changed.checkScripts) showPersistentInfo(CHECK_SCRIPTS, { id: 'check-scripts' });
    },
  };
}

/** The restored list, with the live set and with what is still offered from the list it replaces. */
export function withOffersOf(restored: ProjectScenes, projectId: string | null): ProjectScenes {
  const { earlierSets = [], earlierHidden } = withEarlierSets(loadProjectScenes(projectId));
  // What had been added is in the checkpoint's own set.
  const others = (restored.earlierSets ?? []).filter(({ added }) => !added);
  const all = new Map([...earlierSets, ...others].map((earlier) => [canonical(earlier), earlier]));
  const project = withLiveSet({
    ...restored,
    ...(all.size > 0 ? { earlierSets: [...all.values()] } : {}),
    ...(earlierHidden === undefined ? {} : { earlierHidden }),
  });
  useEarlierSetsStore.setState({ sets: project.earlierSets ?? [], hidden: project.earlierHidden ?? false });
  return project;
}

/**
 * Offer a set that the project is about to lose, or has lost to a newer save.
 * @param lost Leave it out for the live set, which the next opening replaces.
 * @returns Whether there was anything to keep.
 * @throws When it cannot be stored.
 */
export function keepSetForLater(projectId: string, lost?: StoredProjectSet): boolean {
  const set = lost ?? storedSet(liveSet());
  if (Object.keys(set).length === 0) return false;
  const earlier: EarlierSet = { sceneId: `project:${crypto.randomUUID()}`, sceneName: 'Your earlier version', ofProject: true, ...set };
  if (lost) {
    const { added, twice } = mergeEarlier(earlier, [], { activeSceneId: null, scenes: [] });
    if (added.length + twice.length === 0) return false;
  }
  // It replaces nothing, so a tab whose version of the project is an older one can do it, too.
  withoutListCheck(() => updateList(projectId, (project) => ({
    ...project, earlierSets: [...(project.earlierSets ?? []), earlier], earlierHidden: false,
  })));
  return true;
}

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
