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
import { useEarlierSetsStore } from '@/stores/earlierSetsStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import type { GameUIData, UIScreen } from '@/stores/uiBuilderTypes';
import { showPersistentInfo } from '@/lib/toast';
import { screensWithoutScene } from '@/lib/ui/screenScenes';
import { canonical } from '@/lib/utils/canonicalJson';
import { nestsDeeperThan } from '@/lib/utils/nesting';
import { readDialogueFromSceneData, withDialogue } from './sceneDialogue';
import { readGameUiFromSceneData, withGameUi } from './sceneGameUi';
import {
  generateSceneId, hasStoredProjectScenes, loadProjectScenes, saveOpenedProjectScenes, withEarlierSets,
  type ProjectScenes, type SceneEntry,
} from './sceneManager';
import { holdSceneMessages } from './sceneMessages';
import { readSceneId, splitProjectSet, type EarlierSet, type StoredProjectSet } from './sceneSetKeys';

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
  /** Scripts name a conversation in a way that could not be changed to its second version. */
  checkScripts: boolean;
}

export const UNCHANGED: SetOutcome = { kind: 'unchanged', added: [], twice: [], checkScripts: false };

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
  /** Trees that are in the set under another id than they had. */
  treeIds: ReadonlyMap<string, string>;
}

interface MergeOptions {
  /** The name of a second version. */
  rename: (name: string) => string;
  /** The scenes that the incoming set is used in. */
  sceneIds: ReadonlyArray<string | null>;
}

/** Add what `base` does not have, or has another version of. Each item is written as text once. */
function mergeSets(base: ProjectSet, incoming: ProjectSet, { rename, sceneIds }: MergeOptions): Merge {
  const added: string[] = [];
  const twice: string[] = [];

  const screens = [...base.ui.screens];
  const usedIds = new Set(screens.map(({ id }) => id));
  // A second version that was kept before has other ids in its buttons than it came with.
  const firstIds = new Map(screens.flatMap(({ id, standsFor }) => (standsFor?.[0] ? [[id, standsFor[0].id] as const] : [])));
  const ownScreens = new Set([...screens, ...(firstIds.size > 0 ? withScreenIds(screens, firstIds) : [])].map(screenContent));
  const screenIds = new Map<string, string>();
  const seconds: UIScreen[] = [];
  for (const screen of incoming.ui.screens) {
    if (!usedIds.has(screen.id)) {
      seconds.push(screen);
      added.push(screen.name);
      continue;
    }
    // The project has it, perhaps as the second version that it was kept as before.
    if (ownScreens.has(screenContent(screen))) continue;
    const id = newId('screen');
    screenIds.set(screen.id, id);
    const standsFor = sceneIds.map((sceneId) => ({ sceneId, id: screen.id, name: screen.name }));
    seconds.push({ ...screen, id, name: rename(screen.name), standsFor: [...(screen.standsFor ?? []), ...standsFor] });
    twice.push(rename(screen.name));
  }
  screens.push(...(screenIds.size > 0 ? withScreenIds(seconds, screenIds) : seconds));

  const trees: Trees = { ...base.trees };
  const treeIds = new Map<string, string>();
  const ownTrees = new Map(listTrees(trees).map((tree) => [treeContent(tree), tree.id]));
  for (const tree of listTrees(incoming.trees)) {
    if (!Object.hasOwn(trees, tree.id)) {
      trees[tree.id] = tree;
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
    treeIds.set(tree.id, id);
    twice.push(rename(tree.name));
  }
  return { set: { ui: { version: 1, screens, globalTheme: base.ui.globalTheme ?? incoming.ui.globalTheme }, trees }, added, twice, treeIds };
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

/** The only scene in the list that this file can be, or `undefined` when that is not certain. */
function findScene({ scenes }: ProjectScenes, sceneData: unknown): SceneEntry | undefined {
  const only = <T>(found: T[]) => (found.length === 1 ? found[0] : undefined);
  const entities = (scene: unknown) => (scene as { entities?: unknown[] } | null)?.entities;
  if ((entities(sceneData)?.length ?? 0) > 0) {
    const content = canonical(entities(sceneData));
    const same = only(scenes.filter(({ data }) => canonical(entities(data)) === content));
    if (same) return same;
  }
  const name = metadataName(sceneData);
  return only(scenes.length === 1 && scenes[0].data === null ? scenes
    : scenes.filter((entry) => name !== null && (entry.name === name || metadataName(entry.data) === name)));
}

/**
 * The list with the scene that was opened as the active one. A scene that the list does not
 * have for certain becomes one more: taking it for another would write over that one later.
 */
function withOpenScene(project: ProjectScenes, stored: boolean, sceneData: unknown): ProjectScenes {
  const fileId = readSceneId(sceneData);
  const known = fileId !== null ? project.scenes.find(({ id }) => id === fileId) : findScene(project, sceneData);
  if (known) return { ...project, activeSceneId: known.id };
  if (!stored && fileId === null) return project;
  const now = new Date().toISOString();
  const entry: SceneEntry = {
    id: fileId ?? generateSceneId(), name: metadataName(sceneData) ?? 'Main', data: null,
    isStartScene: !stored, createdAt: now, updatedAt: now,
  };
  return { ...project, activeSceneId: entry.id, scenes: stored ? [...project.scenes, entry] : [entry] };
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
    project = withLiveSet(withEarlierSets(withOpenScene(loadProjectScenes(projectId), stored, sceneData)));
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
  const offers = offeredSets();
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
    const project = withOpenScene(loadProjectScenes(projectId), hasStoredProjectScenes(projectId), JSON.parse(json));
    saveOpenedProjectScenes(project, projectId);
    showList(project, setScenes);
  } catch (error) {
    console.error('[Scenes] The open scene could not be marked in the scene list:', error);
  }
}

// ---------------------------------------------------------------------------
// What scenes had of their own
// ---------------------------------------------------------------------------

const mergeEarlier = (earlier: EarlierSet) => mergeSets(liveSet(), limitTo(readSet(earlier), earlier.sceneId), {
  rename: (name) => `${name} (${earlier.sceneName})`, sceneIds: [earlier.sceneId],
});

/** Show each screen only in this scene. */
const limitTo = ({ ui, trees }: ProjectSet, sceneId: string): ProjectSet =>
  ({ trees, ui: { ...ui, screens: ui.screens.map((screen) => ({ ...screen, sceneIds: [sceneId] })) } });

/** What the project does not have of the sets that scenes had, by scene. */
export function offeredSets(): Array<{ sceneId: string; sceneName: string; names: string[] }> {
  return useEarlierSetsStore.getState().sets.flatMap((earlier) => {
    const { added, twice } = holdSceneMessages(() => mergeEarlier(earlier)).value;
    const names = [...added, ...twice];
    return names.length === 0 ? [] : [{ sceneId: earlier.sceneId, sceneName: earlier.sceneName, names }];
  });
}

/** Change the stored list, and what is offered. */
function updateList(projectId: string | null, change: (project: ProjectScenes) => ProjectScenes): void {
  const project = change(loadProjectScenes(projectId));
  saveOpenedProjectScenes(project, projectId);
  useEarlierSetsStore.setState({ sets: project.earlierSets ?? [], hidden: project.earlierHidden ?? false });
}

/**
 * Add what this scene had to the project, as "Keep both" does for a file. It shows only there.
 * @throws When the scene list cannot be stored. Nothing is added then.
 */
export function addEarlierSet(sceneId: string, projectId: string | null): SetOutcome {
  const putBack = keepProjectSet();
  const outcome: SetOutcome = { ...UNCHANGED, added: [], twice: [] };
  try {
    updateList(projectId, (list) => {
      let project = list;
      for (const earlier of list.earlierSets ?? []) {
        if (earlier.sceneId !== sceneId) continue;
        const { set, added, twice, treeIds } = mergeEarlier(earlier);
        applyEdit(set);
        outcome.kind = 'joined';
        outcome.added.push(...added);
        outcome.twice.push(...twice);
        // The scene that is open is in the engine, and goes on with the project's version.
        const scenes = project.scenes.map((entry) => {
          if (entry.id !== sceneId || entry.id === project.activeSceneId || !entry.data) return entry;
          const { value, checkScripts } = withTreeIds(entry.data, treeIds);
          outcome.checkScripts ||= checkScripts;
          return { ...entry, data: value };
        });
        project = { ...project, scenes };
      }
      return withLiveSet({ ...project, earlierSets: (list.earlierSets ?? []).filter((earlier) => earlier.sceneId !== sceneId) });
    });
  } catch (error) {
    putBack();
    throw error;
  }
  return outcome;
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
  const merge = mergeSets(live, incoming, { rename: (name) => `${name} ${SECOND[source]}`, sceneIds });
  const names = [...merge.added, ...merge.twice];
  const { globalTheme } = incoming.ui;
  const otherTheme = globalTheme !== null && canonical(globalTheme) !== canonical(live.ui.globalTheme);
  const question = {
    // An older copy of a file is not worth a question when the project has all of it.
    differs: source !== 'file' || names.length > 0 || otherTheme,
    names, otherTheme, overlaps: merge.set.ui.screens.some(({ name }) => merge.twice.includes(name)),
  };
  if (choice === 'project') return { ...none, ...question };
  if (choice === 'incoming') {
    return { ...none, ...question, outcome: { ...UNCHANGED, kind: 'replaced', added: all }, commit: () => applySet(incoming, true) };
  }
  if (names.length === 0) return { ...none, ...question, treeIds: merge.treeIds };
  return {
    ...question,
    outcome: { ...UNCHANGED, kind: 'joined', added: merge.added, twice: merge.twice },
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

/** The engine refuses a scene that nests deeper than this, and copying it here could overflow the stack. */
const MAX_FILE_DEPTH = 128;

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
  const all = new Map([...earlierSets, ...(restored.earlierSets ?? [])].map((earlier) => [canonical(earlier), earlier]));
  const project = withLiveSet({
    ...restored,
    ...(all.size > 0 ? { earlierSets: [...all.values()] } : {}),
    ...(earlierHidden === undefined ? {} : { earlierHidden }),
  });
  useEarlierSetsStore.setState({ sets: project.earlierSets ?? [], hidden: project.earlierHidden ?? false });
  return project;
}

/**
 * Offer the live set the next time this project is opened. For an author who gives way to a
 * newer version of the project: that one has a set of its own.
 * @throws When it cannot be stored.
 */
export function keepSetForLater(projectId: string, sceneId: string, sceneName: string): void {
  updateList(projectId, (project) => ({
    ...project, earlierSets: [...(project.earlierSets ?? []), { sceneId, sceneName, ...storedSet(liveSet()) }], earlierHidden: false,
  }));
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
