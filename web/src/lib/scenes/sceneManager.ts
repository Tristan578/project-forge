/**
 * Multi-scene management — handles creating, switching, duplicating, and
 * deleting named scenes within a project.
 */

import { sanitizeInstanceRecord, type PrefabInstance } from '../prefabs/prefabInstance';
import { sanitizePrefabDefinition, type Prefab } from '../prefabs/prefabStore';
import { emptySceneFile, isSceneFileEnvelope, isValidSceneFile } from './sceneValidation';
import { isQuotaError } from '../storage/storageQuota';
import { beforeListIsStored, listForTab, sceneListTab } from './sceneListTab';
import { splitProjectSet, type EarlierSet, type StoredProjectSet } from './sceneSetKeys';
import type { SceneProjectType } from './sceneProjectType';
import type { CompletionMode } from '@/lib/playMode/completionMode';

/** Scene payload retained losslessly; persistence validates its full Rust SceneFile schema. */
export interface SceneFileData {
  formatVersion: number;
  sceneName?: string;
  /**
   * `projectType` (#10227) is the engine's: written on every export from its
   * live `ProjectType` resource, applied on load when present. ABSENT means
   * the engine keeps the session's current type on load — never read it as
   * 3D (see `sceneProjectType.ts`).
   */
  metadata?: { name: string; createdAt?: string; modifiedAt?: string; projectType?: SceneProjectType };
  entities: unknown[];
  environment?: unknown;
  postProcessing?: unknown;
  /**
   * Linked prefab instances active in this scene, persisted so their stable
   * ids, source-prefab links and per-field overrides survive save/reopen with
   * zero silent data loss (scene.FR-1 N1). Optional so every pre-existing scene
   * file remains valid with no migration.
   */
  prefabInstances?: PrefabInstance[];
  /**
   * The user-prefab DEFINITIONS `prefabInstances` (transitively) links to,
   * embedded so the scene stays resolvable when opened somewhere that does not
   * already have them in its local `forge-prefabs` library — another browser,
   * or a remixed project under a different account (scene.FR-1 N1). Optional:
   * every pre-existing scene file remains valid, and a scene with no user-
   * prefab instances carries none. See `writePrefabDefinitions` /
   * `readPrefabDefinitions` and `prefabStore.collectTransitivePrefabDefinitions`.
   */
  prefabDefinitions?: Prefab[];
  /**
   * The scene's completion mode (#9998), an editor-side key the engine ignores
   * on load and never writes on export. Optional: absent is the legacy `win`
   * rule, so every pre-existing scene file stays valid with no migration. Read
   * only through `readCompletionModeFromSceneData`, which validates it.
   */
  completionMode?: CompletionMode;
}

/** Defense-in-depth cap on how many instance records one scene load accepts. */
const MAX_PREFAB_INSTANCES_PER_SCENE = 5000;

export interface SceneEntry {
  id: string;
  name: string;
  isStartScene: boolean;
  data: SceneFileData | null;  // null represents an empty scene without a capture
  createdAt: string;
  updatedAt: string;
}

export interface ProjectScenes {
  version: string;
  activeSceneId: string;
  scenes: SceneEntry[];
  /** The save in the cloud that this list is based on (#10600). See `sceneListTab`. */
  basedOn?: number;
  /**
   * The project's menus, HUDs and dialogue, once for all scenes (#10571). In a project from
   * the cloud, the cloud's file decides, and this is what checkpoints take with them.
   */
  shared?: StoredProjectSet;
  /** What scenes had of their own before that. Offered to the author, and never added by itself. */
  earlierSets?: EarlierSet[];
  /** The author does not want to see that offer now. */
  earlierHidden?: boolean;
}

/**
 * A named recovery point — a deep, immutable snapshot of the whole
 * {@link ProjectScenes} taken at a moment the creator (or the AI acting on
 * their behalf) chose. Records are isolated by editor project identity.
 * The store confirms engine application before committing the snapshot through
 * the atomic {@link saveProjectScenes} write.
 */
export interface SceneCheckpoint {
  id: string;
  projectId: string | null;
  label: string;
  createdAt: string;
  snapshot: ProjectScenes;
}

/** Legacy browser-global scene buffer. It is read only for an unsaved migration. */
const LEGACY_SCENES_STORAGE_KEY = 'forge-project-scenes';
/** Legacy browser-global checkpoint list. It is never assigned to a cloud project. */
const LEGACY_CHECKPOINTS_STORAGE_KEY = 'forge-project-scene-checkpoints:v2';
const SCENES_STORAGE_KEY = 'forge-project-scenes:v2';
const CHECKPOINTS_STORAGE_KEY = 'forge-project-scene-checkpoints:v3';
const UNSAVED_STORAGE_SCOPE = 'unsaved';

function storageKey(base: string, projectId: string | null): string {
  if (projectId !== null && (typeof projectId !== 'string' || !projectId.trim())) {
    throw new Error('A valid project identity is required.');
  }
  return projectId === null
    ? `${base}:${UNSAVED_STORAGE_SCOPE}`
    : `${base}:project:${encodeURIComponent(projectId)}`;
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && Number.isFinite(Date.parse(value));
}

/**
 * Upper bound on stored checkpoints. Each snapshot is a full copy of every
 * scene's entity/environment/postProcessing trees, so an unbounded list would
 * march straight into the browser's ~5–10 MB localStorage quota. The newest
 * checkpoint is always retained; the oldest is evicted first.
 */
export const MAX_CHECKPOINTS = 10;

/** Generate a unique scene ID */
export function generateSceneId(): string {
  return `scene_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/** Generate a unique checkpoint ID */
function generateCheckpointId(): string {
  return `ckpt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/** Create initial project with one empty scene */
export function createInitialProject(): ProjectScenes {
  const id = generateSceneId();
  return {
    version: '1.0',
    activeSceneId: id,
    scenes: [{
      id,
      name: 'Main',
      isStartScene: true,
      data: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }],
  };
}

/** Validate entry metadata and every nonempty scene with the engine decoder. */
function isValidSceneEntry(value: unknown, requireEngine = true): value is SceneEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<SceneEntry>;
  return (
    typeof entry.id === 'string' &&
    entry.id.length > 0 &&
    typeof entry.name === 'string' &&
    typeof entry.isStartScene === 'boolean' &&
    isTimestamp(entry.createdAt) && isTimestamp(entry.updatedAt) &&
    (entry.data === null || (requireEngine ? isValidSceneFile(entry.data) : isSceneFileEnvelope(entry.data)))
  );
}

/** Whether this is a scene that came out of storage. The engine has not checked its content. */
export const isStoredSceneEntry = (value: unknown): value is SceneEntry => isValidSceneEntry(value, false);

/**
 * Check container identity, timestamps, one start scene, and full SceneFile
 * payloads before any persistence write or checkpoint eviction.
 */
function isValidProjectScenes(value: unknown, requireEngine = true): value is ProjectScenes {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<ProjectScenes>;
  if (candidate.version !== '1.0') return false;
  if (typeof candidate.activeSceneId !== 'string') return false;
  if (!Array.isArray(candidate.scenes) || candidate.scenes.length === 0) return false;
  if (!candidate.scenes.every((scene) => isValidSceneEntry(scene, requireEngine))) return false;
  const ids = new Set(candidate.scenes.map((s) => s.id));
  if (ids.size !== candidate.scenes.length) return false; // duplicate scene ids
  if (!ids.has(candidate.activeSceneId)) return false; // activeSceneId names no scene
  if (candidate.scenes.filter((scene) => scene.isStartScene).length !== 1) return false;
  if (candidate.shared !== undefined && (typeof candidate.shared !== 'object' || candidate.shared === null)) return false;
  if (candidate.earlierSets !== undefined && !(Array.isArray(candidate.earlierSets) && candidate.earlierSets.every((earlier: unknown) =>
    typeof earlier === 'object' && earlier !== null && typeof (earlier as EarlierSet).sceneId === 'string' && typeof (earlier as EarlierSet).sceneName === 'string'))) return false;
  return true;
}

/** Load one project namespace; numeric legacy container version 1 becomes 1.0.
 *
 * @param projectId Project namespace; null selects the local unassigned project.
 * @returns The saved project with known legacy empty scenes normalized in memory, or a new project only when no value exists.
 * @throws On storage access failure or unsupported/damaged stored data; existing bytes are never rewritten.
 *   `SceneListError` when this tab must not use the list, because another one has saved the project.
 */
export function loadProjectScenes(projectId: string | null = null): ProjectScenes {
  const key = storageKey(SCENES_STORAGE_KEY, projectId);
  let stored = localStorage.getItem(key);
  // Browser-global data predates project identity. It can only be retained for
  // the explicit unsaved workspace: assigning it to whichever cloud project
  // happens to open first would recreate the cross-project overwrite hazard.
  const migratingUnsavedLegacy = stored === null && projectId === null;
  if (migratingUnsavedLegacy) stored = localStorage.getItem(LEGACY_SCENES_STORAGE_KEY);
  if (!stored) return listForTab(createInitialProject(), false, projectId);
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    throw new Error('The saved project is damaged. Its stored data has been preserved; restore a valid checkpoint or backup.');
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const candidate = parsed as Record<string, unknown>;
    if (candidate.version === 1) candidate.version = '1.0';
    if (Array.isArray(candidate.scenes)) {
      for (const entry of candidate.scenes) {
        if (!entry || typeof entry !== 'object' || !entry.data || typeof entry.data !== 'object') continue;
        const data = entry.data as Record<string, unknown>;
        // The old createScene producer emitted only these three fields for
        // empty scenes. Never reinterpret entity-bearing or unknown payloads.
        //
        // Deliberately WITHOUT a `metadata.projectType` (#10227): this runs
        // when the project is read from storage, before the engine has
        // reported the session's type (the store may still be at its 3D
        // default), so stamping a type here would turn "inherit the session's
        // dimension" into "force 3D" for every legacy empty scene in a 2D
        // project. Absent, the engine leaves its current type alone on load,
        // which is the right outcome for a scene that never stated one.
        if (Number.isInteger(data.formatVersion) && (data.formatVersion as number) >= 1 &&
            (data.formatVersion as number) <= 3 && typeof data.sceneName === 'string' &&
            Array.isArray(data.entities) && data.entities.length === 0 &&
            Object.keys(data).every((key) => ['formatVersion', 'sceneName', 'entities'].includes(key))) {
          entry.data = emptySceneFile(data.sceneName);
        }
      }
    }
  }
  if (!isValidProjectScenes(parsed, false)) {
    throw new Error('The saved project uses unsupported or invalid scene data. Its stored data has been preserved; open a supported backup.');
  }
  if (migratingUnsavedLegacy) {
    // Preserve the legacy bytes until the scoped write succeeds. A quota or
    // privacy-mode error must leave the old recovery data intact.
    localStorage.setItem(key, JSON.stringify(parsed));
  }
  return listForTab(parsed, true, projectId);
}

/** Capture one project's stored registry exactly as it is, including "nothing
 * stored yet", so a write that has to be undone can be put back byte for byte
 * (#10380). `loadProjectScenes` cannot serve here: for an empty slot it returns
 * a fresh placeholder project, and saving that back would register a scene that
 * never existed.
 *
 * @returns A function that restores the captured value, or removes the key when nothing was stored.
 */
export function snapshotStoredProjectScenes(projectId: string | null = null): () => void {
  const key = storageKey(SCENES_STORAGE_KEY, projectId);
  const raw = localStorage.getItem(key);
  const tab = sceneListTab(projectId);
  const open = tab?.open ?? null;
  return () => {
    if (tab) tab.open = open;
    if (raw === null) localStorage.removeItem(key);
    else localStorage.setItem(key, raw);
  };
}

/** Store a list that has been checked, unless this tab must not. */
function storeList(project: ProjectScenes, serialized: string, projectId: string | null): void {
  const key = storageKey(SCENES_STORAGE_KEY, projectId);
  if (sceneListTab(projectId) === null) {
    localStorage.setItem(key, serialized);
    return;
  }
  const stored = localStorage.getItem(key);
  const { list, done } = beforeListIsStored(project, stored === null ? null : JSON.parse(stored) as ProjectScenes, projectId);
  localStorage.setItem(key, JSON.stringify(list));
  done();
}

/**
 * Save project scenes to localStorage atomically (scene.FR-3.OP-02).
 *
 * The entire payload is serialized and validated to round-trip BEFORE a single
 * `setItem` write. If serialization or validation fails, the function throws
 * having touched nothing, so the last valid project is preserved rather than
 * overwritten with a partial or corrupt scene. `localStorage.setItem` is itself
 * all-or-nothing, so a quota error or interruption during the write leaves the
 * previously stored value intact — this is the only write to the key, never an
 * incremental one.
 *
 * @param project Complete project whose scenes must pass the running Rust validator.
 * @param projectId Project namespace; null selects the local unassigned project.
 * @returns Nothing; replaces the selected storage value with one validated JSON write.
 * @throws On serialization, validation, namespace, or storage failure; the previous value is preserved.
 */
export function saveProjectScenes(project: ProjectScenes, projectId: string | null = null): void {
  let serialized: string;
  try {
    serialized = JSON.stringify(project);
  } catch {
    throw new Error('Refusing to save project: payload did not serialize cleanly');
  }

  // Validate the exact serialized payload, including Rust component schemas,
  // before replacing the previous saved value.
  let roundTrip: unknown;
  try {
    roundTrip = JSON.parse(serialized);
  } catch {
    throw new Error('Refusing to save project: payload did not round-trip');
  }
  if (!isValidProjectScenes(roundTrip)) {
    throw new Error('Refusing to save project: payload failed validation');
  }

  // Single, all-or-nothing write. On quota/interruption this throws having
  // written nothing, so the prior value remains the last valid project.
  storeList(project, serialized, projectId);
}

/** Move a stored list that cannot be read out of the way, so that the project can have one again. */
export function setDamagedProjectScenesAside(projectId: string): void {
  const key = storageKey(SCENES_STORAGE_KEY, projectId);
  const stored = localStorage.getItem(key);
  if (stored !== null) localStorage.setItem(`${key}:damaged`, stored);
  localStorage.removeItem(key);
}

/** Whether this browser has a scene list for the project. */
export function hasStoredProjectScenes(projectId: string | null = null): boolean {
  return localStorage.getItem(storageKey(SCENES_STORAGE_KEY, projectId)) !== null;
}

/**
 * Save a change to the list itself while a project opens, before the engine is there to
 * check the scenes. For scenes that came out of storage a moment ago, and nothing else.
 * @throws On a list with invalid parts or a storage failure; the previous value is preserved.
 */
export function saveOpenedProjectScenes(project: ProjectScenes, projectId: string | null): void {
  const serialized = JSON.stringify(project);
  if (!isValidProjectScenes(JSON.parse(serialized), false)) throw new Error('Refusing to save project: payload failed validation');
  storeList(project, serialized, projectId);
}

/**
 * Create a new empty scene.
 *
 * @param projectType The project's live dimension (`spriteSlice.projectType`),
 *   stated in the new scene's `metadata.projectType` so the scene is
 *   self-describing — a scene created in a 2D project is a 2D scene, and opens
 *   as one even cold in a fresh engine (#10227). Every production caller
 *   passes it. Omitted, the key is absent and the engine leaves its current
 *   type alone when the scene is loaded, so the scene inherits the session's
 *   dimension: even a caller that forgets cannot flip a 2D project to 3D on
 *   the first switch, it only loses the cold-open self-description.
 */
export function createScene(
  project: ProjectScenes,
  name: string,
  projectType?: SceneProjectType,
): { project: ProjectScenes; sceneId: string } {
  const id = generateSceneId();
  const now = new Date().toISOString();
  const newScene: SceneEntry = {
    id,
    name: name || `Scene ${project.scenes.length + 1}`,
    isStartScene: false,
    data: emptySceneFile(name, projectType),
    createdAt: now,
    updatedAt: now,
  };
  return {
    project: { ...project, scenes: [...project.scenes, newScene] },
    sceneId: id,
  };
}

/** Delete a scene by ID. Can't delete last scene or active scene. */
export function deleteScene(project: ProjectScenes, sceneId: string): { project: ProjectScenes; error?: string } {
  // Check if scene exists first
  const sceneExists = project.scenes.some(s => s.id === sceneId);
  if (!sceneExists) {
    return { project, error: 'Scene not found' };
  }
  if (project.scenes.length <= 1) {
    return { project, error: 'Cannot delete the last scene' };
  }
  if (project.activeSceneId === sceneId) {
    return { project, error: 'Cannot delete the active scene. Switch to another scene first.' };
  }
  const filtered = project.scenes.filter(s => s.id !== sceneId);
  // If deleted scene was start scene, make first remaining scene the start
  const hadStart = project.scenes.find(s => s.id === sceneId)?.isStartScene;
  if (hadStart && filtered.length > 0) {
    filtered[0].isStartScene = true;
  }
  return { project: { ...project, scenes: filtered } };
}

/** Rename a scene */
export function renameScene(project: ProjectScenes, sceneId: string, newName: string): ProjectScenes {
  return {
    ...project,
    scenes: project.scenes.map(s =>
      s.id !== sceneId ? s : {
        ...s, name: newName, updatedAt: new Date().toISOString(),
        // The file has the name, too, and that is what the editor shows when the scene is opened.
        ...(s.data?.metadata === undefined ? {} : { data: { ...s.data, metadata: { ...s.data.metadata, name: newName } } }),
      }
    ),
  };
}

/** Duplicate a scene */
export function duplicateScene(project: ProjectScenes, sceneId: string, newName?: string): { project: ProjectScenes; newSceneId: string } | { error: string } {
  const source = project.scenes.find(s => s.id === sceneId);
  if (!source) return { error: 'Scene not found' };

  const id = generateSceneId();
  const now = new Date().toISOString();
  const duplicate: SceneEntry = {
    id,
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank requested scene-copy name is unset; falls back to a generated name
    name: newName || `${source.name} Copy`,
    isStartScene: false,
    data: source.data ? JSON.parse(JSON.stringify(source.data)) : null,
    createdAt: now,
    updatedAt: now,
  };
  return {
    project: { ...project, scenes: [...project.scenes, duplicate] },
    newSceneId: id,
  };
}

/** Set which scene is the start scene (only one at a time) */
export function setStartScene(project: ProjectScenes, sceneId: string): ProjectScenes {
  return {
    ...project,
    scenes: project.scenes.map(s => ({
      ...s,
      isStartScene: s.id === sceneId,
    })),
  };
}

/** Get scene entry by ID */
export function getSceneById(project: ProjectScenes, sceneId: string): SceneEntry | undefined {
  return project.scenes.find(s => s.id === sceneId);
}

/** Get scene by name */
export function getSceneByName(project: ProjectScenes, name: string): SceneEntry | undefined {
  return project.scenes.find(s => s.name === name);
}

/** Get the active scene */
export function getActiveScene(project: ProjectScenes): SceneEntry | undefined {
  return project.scenes.find(s => s.id === project.activeSceneId);
}

/** Take the sets that scenes of an older list have of their own out of them, and keep them apart. */
export function withEarlierSets(project: ProjectScenes): ProjectScenes {
  const found: EarlierSet[] = [];
  const scenes = project.scenes.map((entry) => {
    if (!entry.data) return entry;
    const { scene, shared } = splitProjectSet(entry.data);
    if (Object.keys(shared).length === 0) return entry;
    found.push({ sceneId: entry.id, sceneName: entry.name, ...shared });
    return { ...entry, data: scene };
  });
  return found.length === 0 ? project : { ...project, scenes, earlierSets: [...(project.earlierSets ?? []), ...found] };
}

/**
 * Save current scene data into the project. An export carries the project's menus, HUDs and
 * dialogue; the list holds those once, not in each scene (#10571).
 */
export function saveCurrentSceneData(project: ProjectScenes, sceneData: SceneFileData): ProjectScenes {
  const { scene, shared } = splitProjectSet(sceneData);
  const list = withEarlierSets(project);
  return {
    ...list,
    shared,
    scenes: list.scenes.map(s =>
      s.id === project.activeSceneId
        ? { ...s, data: scene, updatedAt: new Date().toISOString() }
        : s
    ),
  };
}

/** Switch active scene. Returns the new project state and the scene data to load. */
export function switchScene(project: ProjectScenes, targetSceneId: string): { project: ProjectScenes; sceneToLoad: SceneFileData | null } | { error: string } {
  const target = project.scenes.find(s => s.id === targetSceneId);
  if (!target) return { error: 'Scene not found' };
  if (targetSceneId === project.activeSceneId) return { error: 'Already on this scene' };

  return {
    project: { ...project, activeSceneId: targetSceneId },
    sceneToLoad: target.data,
  };
}

/** Get list of scene names */
export function getSceneNames(project: ProjectScenes): string[] {
  return project.scenes.map(s => s.name);
}

/** Get scene count */
export function getSceneCount(project: ProjectScenes): number {
  return project.scenes.length;
}

/** Import from old single-scene .forge format */
export function importSingleScene(sceneData: SceneFileData): ProjectScenes {
  const id = generateSceneId();
  return {
    version: '1.0',
    activeSceneId: id,
    scenes: [{
      id,
      // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank imported scene name is unset; falls back to sceneName, then a generated default
      name: sceneData.metadata?.name || sceneData.sceneName || 'Main',
      isStartScene: true,
      data: sceneData,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }],
  };
}

/** Export all scenes for file save or cloud */
export function exportAllScenes(project: ProjectScenes): ProjectScenes {
  return JSON.parse(JSON.stringify(project));
}

/**
 * Write the prefab-instance registry into a scene's file data (returns a NEW
 * object; the input is not mutated). This is the save side of the round-trip
 * that keeps instance overrides and stable ids with the scene rather than only
 * in the local prefab store, so a scene copied or reopened elsewhere still
 * carries them (scene.FR-1 N1).
 */
export function writePrefabInstances(
  sceneData: SceneFileData,
  instances: PrefabInstance[],
): SceneFileData {
  return { ...sceneData, prefabInstances: instances.map((i) => ({ ...i, overrides: { ...i.overrides } })) };
}

/**
 * Read the prefab-instance registry back out of a scene's file data. Returns an
 * empty array for a legacy scene that predates the field, so callers never have
 * to guard for its absence.
 *
 * SEC: a scene file is untrusted input (disk, a shared project, or a remixed
 * project under a different account) — every record is validated and
 * malformed/oversized ones are dropped rather than installed as-is
 * (`sanitizeInstanceRecord`), and the array is capped so a crafted scene
 * cannot install an unbounded registry.
 */
export function readPrefabInstances(sceneData: SceneFileData | null | undefined): PrefabInstance[] {
  const raw = sceneData?.prefabInstances;
  if (!Array.isArray(raw)) return [];
  const out: PrefabInstance[] = [];
  for (const entry of raw) {
    if (out.length >= MAX_PREFAB_INSTANCES_PER_SCENE) break;
    const sanitized = sanitizeInstanceRecord(entry);
    if (sanitized) out.push(sanitized);
  }
  return out;
}

/** Cap on how many embedded prefab definitions one scene file's read accepts. */
const MAX_PREFAB_DEFINITIONS_PER_SCENE = 500;

/**
 * Write the transitive user-prefab definitions `instances` links to into a
 * scene's file data (returns a NEW object; the input is not mutated) — the
 * portability counterpart to `writePrefabInstances` (scene.FR-1 N1). Callers
 * pass `prefabStore.collectTransitivePrefabDefinitions(instances)`.
 */
export function writePrefabDefinitions(sceneData: SceneFileData, definitions: Prefab[]): SceneFileData {
  return definitions.length === 0
    ? sceneData
    : { ...sceneData, prefabDefinitions: JSON.parse(JSON.stringify(definitions)) as Prefab[] };
}

/**
 * Read the embedded prefab definitions back out of a scene's file data. SEC:
 * same untrusted-input posture as `readPrefabInstances` — every entry goes
 * through `prefabStore.sanitizePrefabDefinition`'s full structural validation
 * (bounded id/name/category, a real `snapshot` shape, bounded/validated
 * `children`, an overall size cap), not just a shallow presence check, and
 * the array itself is capped. `mergeImportedPrefabDefinitions` re-validates
 * before persisting regardless — this only bounds what reaches that call.
 */
export function readPrefabDefinitions(sceneData: SceneFileData | null | undefined): Prefab[] {
  const raw = sceneData?.prefabDefinitions;
  if (!Array.isArray(raw)) return [];
  const out: Prefab[] = [];
  for (const entry of raw) {
    if (out.length >= MAX_PREFAB_DEFINITIONS_PER_SCENE) break;
    const sanitized = sanitizePrefabDefinition(entry);
    if (sanitized) out.push(sanitized);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Recovery checkpoints (scene.FR-3.OP-02)
// ---------------------------------------------------------------------------

/**
 * Read this project's recovery points without requiring the engine to be ready.
 * Invalid metadata, project references, and scene envelopes are filtered out.
 * Restore and write paths additionally validate every component with Rust.
 * Only legacy records explicitly marked with a null project ID migrate to the
 * unsaved namespace; legacy cloud-project records are never adopted.
 *
 * @param projectId Project namespace; null selects local unassigned recovery points.
 * @returns Stored records in newest-first order with invalid records filtered out; an unreadable store yields an empty list.
 */
export function listCheckpoints(projectId: string | null = null): SceneCheckpoint[] {
  try {
    const key = storageKey(CHECKPOINTS_STORAGE_KEY, projectId);
    let stored = localStorage.getItem(key);
    // A legacy list was browser-global. Only records explicitly marked as
    // unsaved can cross this boundary; a record tagged with a cloud ID is not
    // trustworthy enough to attach to a project that opens later.
    const migratingUnsavedLegacy = stored === null && projectId === null;
    if (migratingUnsavedLegacy) stored = localStorage.getItem(LEGACY_CHECKPOINTS_STORAGE_KEY);
    if (!stored) return [];
    const parsed = JSON.parse(stored);
    if (Array.isArray(parsed)) {
      const checkpoints = parsed.filter(
        (c): c is SceneCheckpoint =>
          !!c && typeof c.id === 'string' && c.id.length > 0 &&
          c.projectId === projectId && typeof c.label === 'string' && c.label.trim().length > 0 &&
          isTimestamp(c.createdAt) && isValidProjectScenes(c.snapshot, false)
      );
      if (migratingUnsavedLegacy && checkpoints.length > 0) {
        localStorage.setItem(key, JSON.stringify(checkpoints));
      }
      return checkpoints;
    }
  } catch { /* ignore corrupt checkpoint store */ }
  return [];
}

/**
 * Persist the checkpoint list under quota pressure without ever corrupting the
 * active project — checkpoints live under their own key, so a failed write here
 * leaves `forge-project-scenes` untouched. The list is written newest-first and
 * capped to {@link MAX_CHECKPOINTS}; if the write still exceeds quota the oldest
 * entries are evicted one at a time and retried. The newest checkpoint (index 0)
 * is never dropped. If even a single checkpoint cannot fit, the error is
 * surfaced with the prior store left as-is.
 */
function persistCheckpoints(checkpoints: SceneCheckpoint[], projectId: string | null): SceneCheckpoint[] {
  let candidate = checkpoints.slice(0, MAX_CHECKPOINTS);
  for (;;) {
    try {
      localStorage.setItem(storageKey(CHECKPOINTS_STORAGE_KEY, projectId), JSON.stringify(candidate));
      return candidate;
    } catch (err) {
      if (!isQuotaError(err) || candidate.length <= 1) {
        throw err instanceof Error || err instanceof DOMException ? err : new Error('Failed to persist checkpoint');
      }
      // Drop the oldest (tail) and retry — never the checkpoint just created.
      candidate = candidate.slice(0, candidate.length - 1);
    }
  }
}

/**
 * Capture a named recovery checkpoint from the given project. The snapshot is a
 * deep clone, so later edits to the live project never mutate a stored
 * checkpoint. Does not touch the active project's storage key.
 *
 * @param project Complete project to clone and validate before any eviction or write.
 * @param label Optional text label; blank or omitted labels use an ISO timestamp.
 * @param projectId Project namespace; null selects local unassigned recovery points.
 * @returns The new checkpoint and the retained newest-first list after count/quota eviction.
 * @throws On invalid data, unavailable validation, invalid label/namespace, or storage failure. A failed write preserves the old checkpoint store.
 */
export function createCheckpoint(
  project: ProjectScenes,
  label?: string,
  projectId: string | null = null,
): { checkpoint: SceneCheckpoint; checkpoints: SceneCheckpoint[] } {
  const snapshot: unknown = JSON.parse(JSON.stringify(project));
  if (!isValidProjectScenes(snapshot)) throw new Error('Checkpoint payload failed validation. Existing recovery points are intact; reload the editor and try again.');
  if (label !== undefined && typeof label !== 'string') throw new Error('Checkpoint label must be text.');
  const checkpoint: SceneCheckpoint = {
    id: generateCheckpointId(),
    projectId,
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a whitespace-only checkpoint label (after trim) is unset; falls back to a timestamped name
    label: label?.trim() || `Checkpoint ${new Date().toISOString()}`,
    createdAt: new Date().toISOString(),
    snapshot,
  };
  // Newest first, then persist (with eviction under quota pressure).
  const checkpoints = persistCheckpoints([checkpoint, ...listCheckpoints(projectId)], projectId);
  return { checkpoint, checkpoints };
}

/**
 * Read a validated checkpoint snapshot without mutating storage.
 *
 * The scene store applies and confirms the active scene before calling
 * saveProjectScenes. Keeping preparation separate prevents a rejected engine
 * load from replacing the previous valid save. Unknown IDs and records from
 * another project return an error.
 *
 * @param checkpointId ID of a stored recovery point to prepare.
 * @param projectId Project namespace; null selects local unassigned recovery points.
 * @returns A validated deep-cloned project, or an error for a missing/invalid checkpoint. Does not load the engine or write storage.
 */
export function restoreCheckpoint(
  checkpointId: string,
  projectId: string | null = null,
): { project: ProjectScenes } | { error: string } {
  const found = listCheckpoints(projectId).find((c) => c.id === checkpointId);
  if (!found) return { error: 'Checkpoint not found' };
  const restored = JSON.parse(JSON.stringify(found.snapshot)) as ProjectScenes;
  if (!isValidProjectScenes(restored)) return { error: 'The checkpoint could not be validated by the engine. Reload the editor and try again.' };
  // Preparation only: the caller commits after the engine confirms application.
  return { project: restored };
}

/** Delete a checkpoint by ID. Missing IDs are a no-op.
 *
 * @param checkpointId Checkpoint ID to remove; an unknown ID leaves the list unchanged.
 * @param projectId Project namespace; null selects local unassigned recovery points.
 * @returns The remaining list after writing it to the selected checkpoint store.
 * @throws On namespace or storage write failure.
 */
export function deleteCheckpoint(checkpointId: string, projectId: string | null = null): SceneCheckpoint[] {
  const remaining = listCheckpoints(projectId).filter((c) => c.id !== checkpointId);
  localStorage.setItem(storageKey(CHECKPOINTS_STORAGE_KEY, projectId), JSON.stringify(remaining));
  return remaining;
}
