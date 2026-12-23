/**
 * Opening the scenes of a project from the cloud (#10600), and what this tab knows about the
 * cloud from then on. See `specs/2026-12-23-project-scenes-in-the-cloud.md`.
 */

import { openProjectSet } from '@/lib/scenes/projectSet';
import {
  hasStoredProjectScenes, loadProjectScenes, saveOpenedProjectScenes, setDamagedProjectScenesAside, withEarlierSets,
  type ProjectScenes, type SceneEntry, type SceneFileData,
} from '@/lib/scenes/sceneManager';
import { keepScenesHere, showScenesOnlyHere } from '@/lib/scenes/scenesOnlyHere';
import { readSceneId, splitProjectSet } from '@/lib/scenes/sceneSetKeys';
import { isSceneFileEnvelope } from '@/lib/scenes/sceneValidation';
import { showPersistentError, showPersistentInfo } from '@/lib/toast';
import { readSceneList, type SceneItem } from './sceneList';
import { sceneVersion } from './sceneVersion';

/** What `GET /api/projects/[id]` answers, as far as it matters here. */
export interface CloudProject {
  sceneData: unknown;
  updatedAt?: string | undefined;
  /** Missing in the answer of a server from before. */
  saveRevision?: number | undefined;
  scenes?: unknown;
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
  /** The save that this tab's version of the project is based on. */
  revision: number;
  /** Contents that the cloud has. */
  known: Set<string>;
  /** Whether the cloud has a list of the project's scenes. */
  hasList: boolean;
  /** Whether this browser holds all of the project's scenes. If not, a save leaves the list alone. */
  complete: boolean;
  /** Saves whose answer got lost. */
  unconfirmed: Set<string>;
}

let session: CloudSession | null = null;

/** The session of this project, or `null` if it was not opened from a server that knows scenes. */
export const cloudSession = (projectId: string): CloudSession | null => (session?.projectId === projectId ? session : null);

/** What the cloud had when this browser last saved or opened the project: versions by scene. */
interface CloudNote { revision: number; versions: Record<string, string> }

const noteKey = (projectId: string) => `forge-project-scenes-cloud:v1:project:${encodeURIComponent(projectId)}`;

function readNote(projectId: string): CloudNote | null {
  try {
    const note = JSON.parse(localStorage.getItem(noteKey(projectId)) ?? 'null') as CloudNote | null;
    return typeof note?.revision === 'number' && typeof note.versions === 'object' && note.versions !== null ? note : null;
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
  items: SceneItem[] | null;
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

/** Run `task` for each, a few at a time. The first failure stops it. */
export async function forEachParallel<T>(items: T[], task: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await task(item);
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
const isCurrent = ({ projectId, project, items, local }: LoadedProject) =>
  items === null || (local !== null && readNote(projectId)?.revision === project.saveRevision);

/**
 * Load the scenes that this browser does not have.
 * @throws When one cannot be loaded. The project must not be opened then: it would look as if
 *   the scene did not exist.
 */
export async function loadCloudScenes(projectId: string, project: CloudProject): Promise<LoadedProject> {
  const items = readSceneList(project.scenes)?.items ?? null;
  const contents = new Map<string, SceneFileData>();
  const scene = isSceneFileEnvelope(project.sceneData) ? splitProjectSet(project.sceneData as unknown as SceneFileData).scene : null;
  const open = scene && { id: readSceneId(project.sceneData), scene, version: await sceneVersion(scene) };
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
    const loaded: LoadedProject = { projectId, project, items, contents, open, local, damaged, versions };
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

type SetScenes = Parameters<typeof openProjectSet>[0]['setScenes'];

/**
 * Open what `loadCloudScenes` loaded: the list of scenes, and the project's menus and dialogue.
 * What only this browser has is kept apart and offered. Never throws.
 */
export function openCloudScenes(loaded: LoadedProject, setScenes: SetScenes): void {
  const { projectId, project, items, contents, open, local, versions } = loaded;
  const note = readNote(projectId);
  const changedHere = (id: string) => (note === null || versions.get(id) !== note.versions[id]);
  const aside: SceneEntry[] = [];
  let complete = true;
  const attempt = (change: () => void) => {
    try {
      change();
    } catch (error) {
      console.error('[Scenes] The scenes of this project do not fit into this browser:', error);
      complete = false;
    }
  };

  showScenesOnlyHere(projectId);
  if (!isCurrent(loaded) && items !== null) {
    // The cloud's list is the project. What was here and is not there is kept apart first.
    const inCloud = new Set(items.map(({ id, version }) => (id === open?.id ? open.version : version)));
    const stamp = project.updatedAt ?? new Date().toISOString();
    const list: ProjectScenes = {
      version: '1.0',
      // An envelope without the id cannot come from today's editor. `openProjectSet` finds its scene.
      activeSceneId: open?.id ?? items[0].id,
      scenes: items.map(({ id, name, isStart, version }) => ({
        id, name, isStartScene: isStart, createdAt: stamp, updatedAt: stamp,
        data: id === open?.id ? open.scene : version === null ? null : contents.get(version) ?? null,
      })),
      ...(local?.earlierSets ? { earlierSets: local.earlierSets } : {}),
      ...(local?.earlierHidden === undefined ? {} : { earlierHidden: local.earlierHidden }),
    };
    const only = (local?.scenes ?? []).filter(({ id }) => versions.has(id) && !inCloud.has(versions.get(id)!) && changedHere(id));
    attempt(() => {
      if (loaded.damaged) setDamagedProjectScenesAside(projectId);
      keepScenesHere(projectId, only);
      saveOpenedProjectScenes(list, projectId);
      aside.push(...only);
    });
  }

  openProjectSet({ projectId, sceneData: project.sceneData, setScenes });

  // The engine shows the cloud's version of the open scene, so the list gets that one, too.
  if (complete && open) {
    attempt(() => {
      const list = loadProjectScenes(projectId);
      const entry = list.scenes.find(({ id }) => id === list.activeSceneId);
      if (!entry) return;
      const version = versions.get(entry.id);
      // A list from before has no note. Its time is all there is to tell which one is later.
      const isLater = note === null ? Date.parse(entry.updatedAt) > Date.parse(project.updatedAt ?? '') : changedHere(entry.id);
      if (isCurrent(loaded) && version !== undefined && version !== open.version && isLater) {
        keepScenesHere(projectId, [entry]);
        aside.push(entry);
      }
      saveOpenedProjectScenes({
        ...list, scenes: list.scenes.map((other) => (other === entry ? { ...entry, data: open.scene } : other)),
      }, projectId);
      const stored = Object.fromEntries((items ?? []).flatMap(({ id, version: inCloud }) => (inCloud === null ? [] : [[id, inCloud]])));
      if (project.saveRevision !== undefined) {
        writeNote(projectId, { revision: project.saveRevision, versions: { ...stored, [entry.id]: open.version } });
      }
    });
  }

  session = project.saveRevision === undefined ? null : {
    projectId, revision: project.saveRevision, complete, hasList: items !== null, unconfirmed: new Set(),
    known: new Set((items ?? []).flatMap(({ version }) => version ?? [])),
  };
  if (!complete && items !== null && items.length > 1) {
    showPersistentError(
      'This browser has no room for all scenes of this project, so you can edit only the open one here. '
      + 'The others are safe in the cloud. Free up browser storage and reload to get them.',
      { id: 'scenes-do-not-fit' },
    );
  }
  if (aside.length > 0) {
    showPersistentInfo(
      `This browser has other versions of scenes than the cloud: ${quoteNames(aside)}. `
      + 'You find them in the Scene Browser, under "Only in this browser".',
      { id: 'scenes-only-here' },
    );
  }
}
