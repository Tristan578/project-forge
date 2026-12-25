/**
 * Scene slice - manages scene file state, multi-scene, export, cloud state, terrain, and scene transitions.
 */

import { StateCreator, StoreApi } from 'zustand';
import type { CompletionMode, EngineMode, GameComponentData, ProjectType, SceneGraph, SceneTransitionConfig, TerrainDataState } from './types';
import type { LoosePartial } from '@/lib/types/looseOptional';
import { DEFAULT_TRANSITION } from './types';
import {
  loadProjectScenes,
  saveProjectScenes,
  createScene as createSceneIn,
  deleteScene as deleteSceneIn,
  duplicateScene as duplicateSceneIn,
  renameScene,
  setStartScene as setStartSceneIn,
  switchScene as switchSceneIn,
  saveCurrentSceneData,
  readPrefabInstances,
  readPrefabDefinitions,
  writePrefabInstances,
  writePrefabDefinitions,
  createCheckpoint as createCheckpointIn,
  listCheckpoints as listCheckpointsIn,
  restoreCheckpoint as restoreCheckpointIn,
  deleteCheckpoint as deleteCheckpointIn,
  type ProjectScenes,
  type SceneFileData,
  type SceneCheckpoint,
} from '@/lib/scenes/sceneManager';
import { captureActiveScene, type SceneCapture } from '@/lib/scenes/captureScene';
import { applyPendingEdits } from '@/lib/workspace/pendingEdits';
import { newSceneExportRequestId } from '@/lib/engine/sceneExportWire';
import type { MeshOperationSent } from '@/lib/engine/meshOperations';
import { ENGINE_GAVE_NO_DETAIL, boundEngineError, describeSceneRefusal, emptySceneFile, setSceneValidator } from '@/lib/scenes/sceneValidation';
import {
  EngineDispatchThrewError,
  engineThrewMessage,
  sceneDispatchFailureMessage,
} from '@/lib/scenes/engineDispatchThrew';
import { describeNewSceneRefusal, type NewSceneRefusal } from '@/lib/scenes/newSceneRefusal';
import { clearSceneLoadRefusal, describeSceneLoadRefusal, showSceneLoadRefusal, type SceneLoadRefusal } from '@/lib/scenes/sceneLoadRefusal';
import { applyCheckpointScene, captureCheckpointScene } from '@/lib/scenes/checkpointRecovery';
import {
  loadPrefabInstances,
  savePrefabInstancesToStorage,
  mergeImportedPrefabDefinitions,
  collectTransitivePrefabDefinitions,
  loadPrefabs,
  getBuiltInPrefabs,
  savePrefabsToStorage,
  stagePrefabInstancesForExport,
  discardStagedPrefabInstancesForExport,
  type Prefab,
} from '@/lib/prefabs/prefabStore';
import type { PrefabInstance } from '@/lib/prefabs/prefabInstance';
import { noteSceneTextures } from '@/lib/assets/textureKinds';
import { stageSceneAudio, clearStagedSceneAudio } from '@/lib/audio/sceneAudioManifest';
import {
  clearStagedSceneCompletionMode,
  readCompletionModeFromSceneJson,
  stageSceneCompletionMode,
  withCompletionMode,
} from '@/lib/scenes/sceneCompletionMode';
import { sceneSpriteAnimationOpened } from '@/lib/sprite/playSpriteAnimation';
import { readSpriteAnimationFromSceneData, type SceneSpriteAnimation } from '@/lib/sprite/spriteAnimationWire';
import { readPlayDataFromSceneData, type ScenePlayData } from '@/lib/scenes/scenePlayData';
import { sceneAccepted } from '@/lib/scenes/deletedEntities';
import {
  adoptOpenScene, describeScreensWithoutScene, keepProjectSet, planCheckpointSet, planFileSet, showScreensInCopy, takeFileSet, UNCHANGED,
  withOffersOf,
  type SetChoice, type SetOutcome,
} from '@/lib/scenes/projectSet';
import { withDialogue } from '@/lib/scenes/sceneDialogue';
import { withGameUi } from '@/lib/scenes/sceneGameUi';
import { useDialogueStore } from '@/stores/dialogueStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { recoverySceneReplaced, recoverySceneSwitched } from '@/lib/storage/autoSave';
import { SceneListError } from '@/lib/scenes/sceneListTab';
import { showError, showPersistentError, showPersistentInfo } from '@/lib/toast';
import {
  buildTemplateSceneFile,
  buildTemplateGameComponents,
} from '@/lib/templates/templateSceneFile';
import { useMusicArrangementStore, readArrangementFromSceneData } from '@/lib/music/arrangementStore';

/** Project scenes reduced to the shape the store mirrors for the Scene Browser. */
function toSceneList(project: ProjectScenes) {
  return project.scenes.map((s) => ({ id: s.id, name: s.name, isStartScene: s.isStartScene }));
}

/**
 * A save lockout after scene validation/rejection or a thrown engine dispatch.
 * The viewport may be empty, stale, or partly overwritten and cannot safely
 * replace the stored scene.
 *
 * Deliberately NOT the same fact as `loadScene` returning `false`: that boolean
 * conflates rejection with *deferral*, because `loadScene` also returns false
 * when there is no dispatcher yet (the engine mounts after the editor page, so
 * a healthy cold open takes that branch every time). Deferral does not create
 * a lockout; rejection policy and thrown-dispatch policy are independent.
 */
export interface SceneLoadError {
  /** User-facing sentence naming what went wrong. Never blank. */
  reason: string;
  /** `Date.now()` when the failure creates this lockout. */
  at: number;
}

/**
 * The scene JSON could not be turned into prefab state — malformed or
 * non-array `prefabDefinitions`, or a definition graph with a missing
 * reference or a cycle (`mergeImportedPrefabDefinitions` fail-hard rejects
 * those; individual malformed entries are dropped fail-soft before it).
 */
const PREFAB_LOAD_REJECTION =
  'This scene could not be opened: its prefab data is invalid or its prefab references form a cycle.';

/** The file is no scene, or nests so deeply that reading it is not safe. The engine was not asked. */
const UNREADABLE_LOAD_REJECTION = 'This scene could not be opened: the file could not be read.';

/** The engine itself answered `{ success: false }` — e.g. the scene JSON is too large. */
const ENGINE_LOAD_REJECTION =
  'This scene could not be opened: the engine refused to load it.';

/** The dispatch threw. The message is appended so the cause is not swallowed. */
const ENGINE_LOAD_THREW = 'This scene could not be opened: the engine failed while loading it.';

/**
 * Was this lockout raised by a THROWN dispatch (as opposed to a clean
 * `{success:false}` rejection)? A throw can have despawned the outgoing scene
 * mid-apply, so a capture taken while such a lockout stands is a capture of a
 * possibly-wrecked viewport — `restoreCheckpoint`'s recovery branch uses this
 * to refuse to re-enable saving over that capture (#10079).
 */
function isEngineLoadThrewLockout(error: SceneLoadError | null): boolean {
  return error !== null && error.reason.startsWith(ENGINE_LOAD_THREW);
}

/** Editor scene metadata, engine operations, persistence, and recovery state. */
export interface SceneSlice {
  /** Name displayed for the active viewport. */
  sceneName: string;
  /** The name that the author gave the open scene since it was loaded. The engine does not know it. */
  newSceneName: string | null;
  /** Whether the active viewport has unsaved edits. */
  sceneModified: boolean;
  /**
   * The project has changes that the cloud lacks (#10600) or, without a project, that no downloaded
   * file has. `sceneModified` cannot say that: every automatic export for the recovery copy clears it.
   */
  cloudModified: boolean;
  /** The open scene has changes that the author has not saved: to the cloud or, without a project, as a file. */
  openSceneModified: boolean;
  /** Invalidates asynchronous scene work when another scene is requested. */
  sceneOperationRevision: number;
  /**
   * How many scenes the engine has reported as loaded (`SCENE_LOADED`). Accepting a scene is not
   * loading it: between the two the outgoing objects are still there.
   */
  sceneLoadCount: number;
  /** Goes up when the engine has accepted another scene. Unlike the revision, not for a request that fails. */
  openedSceneCount: number;
  /** Whether periodic local saves are enabled. */
  autoSaveEnabled: boolean;
  /** Stored project scene summaries for the Scene Browser. */
  scenes: Array<{ id: string; name: string; isStartScene: boolean }>;
  /** Stored scene currently selected, or null before project setup. */
  activeSceneId: string | null;
  /** Whether a Scene Browser switch is in progress. */
  sceneSwitching: boolean;
  /** Active transition overlay and target metadata. */
  sceneTransition: {
    active: boolean;
    config: SceneTransitionConfig | null;
    targetScene: string | null;
    transitionId: string | null;
  };
  /** Transition defaults merged into scene-switch requests. */
  defaultTransition: SceneTransitionConfig;
  /** Terrain metadata mirrored by entity ID. */
  terrainData: Record<string, TerrainDataState>;
  /** Whether an export UI operation is active. */
  isExporting: boolean;
  /** Current project identifier, or null for an unsaved project. */
  projectId: string | null;
  /** Invalidates asynchronous work when the project changes. */
  projectRevision: number;
  /** Whether checkpoint capture or restore is in progress. */
  checkpointBusy: boolean;
  /** Recovery guidance from the latest checkpoint failure. */
  checkpointError: string | null;
  /** Status of the current or latest cloud-save request. */
  /** `files_missing`: the scene is saved, but not all of its files (#10565). */
  cloudSaveStatus: 'idle' | 'saving' | 'storing_files' | 'saved' | 'files_missing' | 'error';
  /** ISO timestamp of the latest successful cloud save. */
  lastCloudSave: string | null;
  /**
   * Set after a stranding rejection or thrown dispatch while the viewport
   * cannot safely be saved. A later non-replacing rejection preserves an
   * existing throw lockout. See {@link SceneLoadError} for why this exists alongside
   * `loadScene`'s boolean rather than instead of it.
   *
   * Two consumers, and both are load-bearing: `SceneLoadErrorNotice` renders
   * the load failure instead of leaving an untrusted viewport unexplained, and every
   * save path refuses while it is set — otherwise the next Ctrl+S, cloud save
   * or autosave tick could serialize the engine's empty or corrupted scene over the
   * project's stored `sceneData` (#10056).
   */
  sceneLoadError: SceneLoadError | null;

  /**
   * Ask the engine to serialize the current scene.
   *
   * The result arrives asynchronously as the `forge:scene-exported` DOM event.
   * Pass `requestId` (from `newSceneExportRequestId()`) to have it echoed back
   * on that event so a listener can tell its own answer from an export someone
   * else triggered (PF-1103). Callers that just want the scene persisted (the
   * debounced autosave, the chat tool) can omit it.
   *
   * No-ops while {@link sceneLoadError} is set: the engine is not holding this
   * project's scene, so exporting it would write an empty scene over the stored
   * one (#10056).
   */
  saveScene: (requestId?: string) => void;
  /**
   * Queue scene JSON in the engine. True means accepted for later application,
   * not that the viewport changed. Recovery waits for SCENE_LOADED and a
   * correlated export before committing its active save. Returns false when
   * validation or engine dispatch rejects the load. Audio rollback is attempted
   * and prefab instances/definitions are restored independently on a best-effort
   * basis; storage failures are logged and may leave a partial prefab rollback.
   *
   * A `false` return is NOT by itself an error: it also means "no dispatcher
   * yet", which is the normal cold-open path. {@link sceneLoadError} is the
   * field that records a stranding rejection or thrown dispatch. An accepted
   * load clears it; this primitive does not wait for engine confirmation.
   *
   * `rejectionStrandsEditor` says what a REJECTION means for this caller, and
   * defaults to `true`. `true` is the primitive's safe default and the
   * cold-open case: a rejection leaves no trustworthy scene on screen, so it
   * sets {@link sceneLoadError} and every save path locks down. A caller that
   * is loading a scene OVER an intact outgoing scene — a scene switch, a file
   * import, an auto-save restore — passes `false`: the rejected INCOMING scene
   * never displaced the outgoing one, so the editor is not stranded, the
   * `false` return still tells the caller to surface its own error, and saving
   * of the still-live outgoing scene stays enabled (#10056). Such a caller
   * gets no {@link sceneLoadError}, so it reads {@link sceneLoadRefusal} right
   * after the `false` to name the cause.
   *
   * `strandOnThrow` is a SEPARATE fact and defaults to `true` independently of
   * `rejectionStrandsEditor`. A thrown dispatch is not a clean `{success:false}`
   * rejection: an explicit rejection means the engine kept the outgoing scene,
   * but a throw can leave it despawned mid-apply — the viewport can no longer be
   * trusted. So a caller that passes `rejectionStrandsEditor: false` (a switch /
   * import loading over an intact scene) still wants a THROWN dispatch to strand
   * the editor and lock saving, and gets that by leaving `strandOnThrow` at its
   * `true` default: {@link sceneLoadError} is set with the `ENGINE_LOAD_THREW`
   * reason before the error propagates, so the next autosave / Ctrl+S / cloud
   * save cannot serialize the wrecked engine scene over the stored one (#10079).
   *
   * "Thrown" covers both ways a dispatcher can report it: by rethrowing, or —
   * as the one the editor registers (`useEngineEvents`) does — by catching the
   * throw and answering `{ success: false, threw: true }`. Both are re-raised
   * at the dispatch as ONE `EngineDispatchThrewError`, so the policy above
   * reads the same for both (#10202) and a caller's `catch` can tell "the
   * engine threw and saving is locked" apart from any other failure with
   * `instanceof` — only the typed error carries the lockout claim.
   *
   * @param json Serialized scene to load.
   * @param opts Independent rejection and throw lockout policies, both default true.
   * @returns Whether the engine accepted the request, not whether it applied it.
   *   On `false`, {@link sceneLoadRefusal} says why (or `null`: no engine).
   * @throws {EngineDispatchThrewError} The engine call threw (its text as the
   *   message, bounded; the original throw as `cause` when the dispatcher
   *   rethrew one), after rollback attempts and the optional lockout. A
   *   failed pre-dispatch registry write is a `false` return, not a throw.
   */
  loadScene: (json: string, opts?: LoadSceneOptions) => boolean;
  /** What the last accepted {@link loadScene} or {@link restoreCheckpoint} did to the project's menus, HUDs and dialogue. */
  sceneSetOutcome: () => SetOutcome;
  /**
   * Return false when no engine is available or it rejects the new scene.
   * A successful new scene clears {@link sceneLoadError}: an empty scene the
   * user asked for deliberately IS trustworthy, so saving is allowed again.
   * A thrown dispatch sets a save lockout before audio/prefab-instance rollback,
   * logs any storage rollback failure, and rethrows the engine error as an
   * `EngineDispatchThrewError`. A dispatcher that caught the throw and
   * answered `{ success: false, threw: true }` (the editor's own) is
   * re-raised and treated the same (#10202).
   *
   * A registry write that fails BEFORE the dispatch is a refusal, not a
   * throw: nothing was asked of the engine, the scene on screen is unchanged,
   * and this returns `false` (same contract as {@link loadScene}'s
   * `restorePrefabInstances`). It used to escape as a plain error that every
   * caller's `catch` then reported as an engine failure with a lockout that
   * did not exist (#10202 review). Every `false` records WHY in
   * {@link newSceneRefusal}, so a caller can name the real cause instead of
   * attributing a storage refusal, or a not-yet-attached engine, to the
   * engine.
   *
   * Only the engine throwing — the typed error out of the dispatch — rolls
   * the registry, the audio stash and the staged mode back. A JS failure
   * AFTER the engine accepted (a store subscriber that threw, the arrangement
   * store refusing to hydrate) propagates as the plain error it is and rolls
   * nothing back: the engine holds the empty scene by then, so a registry
   * restored to the outgoing scene's instances would describe a scene that
   * is gone and attach them to the empty one on the next save (#10202
   * review).
   *
   * @param opts.completionMode The mode the empty scene opens with (#9998).
   *   Staged for the `SCENE_LOADED` this command emits — the same boundary
   *   that clears the outgoing scene's mode, so writing it any earlier would be
   *   wiped. `scene_create` passes the brief's mode here; omitted, the new
   *   scene is legacy `win`.
   * @param opts.isSwitch It is a scene of the project that has no content yet.
   * @returns Whether the engine accepted a new scene.
   * @throws {EngineDispatchThrewError} The engine call threw; prefab rollback
   *   may remain partial.
   */
  newScene: (opts?: { completionMode?: CompletionMode | undefined; isSwitch?: boolean | undefined }) => boolean;
  /**
   * Why the most recent {@link newScene} call answered `false`, or `null` if
   * it answered `true`, threw, or has not been called.
   *
   * Three unrelated facts share that boolean, and two of them are not the
   * engine's doing: there was no engine attached yet (the normal cold open),
   * or browser storage refused the registry write that precedes the dispatch
   * (`registry_not_cleared`). Reporting all three as "the engine did not
   * accept a new scene" sent the user looking at the wrong thing (#10202
   * review). Read this immediately after the call — both are synchronous —
   * and put the words through `describeNewSceneRefusal`.
   */
  newSceneRefusal: () => NewSceneRefusal | null;
  /**
   * Why the most recent {@link loadScene} call answered `false`, or `null` if
   * it answered `true`, threw, found no engine attached, or has not been
   * called. Beside a `false`, `null` therefore means no engine was attached.
   *
   * Recorded on every refusal, whether or not `rejectionStrandsEditor` locked
   * saving. A caller that opted out of the lockout (the Scene Browser switch,
   * the auto-save restore, the toolbar import, the `load_scene` and
   * `switch_scene` tools) gets no `sceneLoadError`, so without this it had
   * nothing but a guess to tell the person. Read it immediately after the
   * call, since both are synchronous; a later `loadScene`, including the
   * replay of a deferred load, replaces it. Word it with
   * `describeSceneLoadRefusal`.
   */
  sceneLoadRefusal: () => SceneLoadRefusal | null;
  /**
   * Is the engine's command dispatcher attached to this slice yet?
   *
   * Tells a DEFERRED `loadScene` from a refused one. `loadScene` answers
   * `false` both when there was no engine to ask (the normal cold open — the
   * engine mounts after the editor page) and when the load was refused, and a
   * UI surface that reports every `false` as a refusal accuses a healthy
   * editor of an error it did not commit (#10056). Read this immediately
   * after the call; both are synchronous, so nothing can change in between.
   * For the cause of a refusal, read {@link sceneLoadRefusal} (whose `null`
   * beside a `false` is this same no-engine case). For `newScene`,
   * {@link newSceneRefusal} answers both questions.
   *
   * NOT the same fact as `sceneLoadError`: a rejected `new_scene` deliberately
   * leaves the (still trustworthy) outgoing scene's saves enabled and so sets
   * no error, which is exactly why the boolean needs this rather than that.
   */
  isEngineAttached: () => boolean;
  /** Update the displayed scene name. */
  setSceneName: (name: string) => void;
  /** The author renames the open scene: here, in the list of scenes, and in the next export. @returns Whether the list could be stored. */
  renameOpenScene: (name: string) => boolean;
  /** Update the active scene dirty flag. */
  setSceneModified: (modified: boolean) => void;
  setCloudModified: (modified: boolean) => void;
  setOpenSceneModified: (modified: boolean) => void;
  /** Enable or disable periodic local saving. */
  setAutoSaveEnabled: (enabled: boolean) => void;
  /** Replace stored scene summaries and active scene ID. */
  setScenes: (scenes: Array<{ id: string; name: string; isStartScene: boolean }>, activeId: string | null) => void;
  /** Update the switch-in-progress flag. */
  setSceneSwitching: (switching: boolean) => void;
  /** Run a transition around a scene-switch request. */
  startSceneTransition: (targetScene: string, configOverride?: Partial<SceneTransitionConfig>) => Promise<void>;
  /** Merge new transition defaults. */
  setDefaultTransition: (config: Partial<SceneTransitionConfig>) => void;
  /**
   * Spawn a terrain. Returns the new entity's id **synchronously** so callers can
   * immediately target it (reparent/transform/material) without waiting for the
   * async SELECTION_CHANGED round-trip. Returns `undefined` when the engine isn't
   * loaded yet (`dispatchCommand` is null) and nothing was spawned — callers MUST
   * guard on the result. Do NOT read `primaryId` after calling this; it is not
   * updated until the engine emits SELECTION_CHANGED.
   */
  spawnTerrain: (terrainData?: LoosePartial<TerrainDataState>, name?: string) => string | undefined;
  /** Dispatch updated terrain parameters for an entity. */
  updateTerrain: (entityId: string, terrainData: TerrainDataState) => void;
  /** Dispatch a terrain brush operation at a local position. */
  sculptTerrain: (entityId: string, position: [number, number], radius: number, strength: number) => void;
  /** Mirror terrain metadata received from the engine. */
  setTerrainData: (entityId: string, data: TerrainDataState) => void;
  // `csgUnion`, `csgSubtract`, `csgIntersect` and `combineMeshes` answer
  // whether the engine took the command. Whether it then did it comes on an event, which
  // echoes `requestId`: see `lib/engine/meshOperations.ts`.
  /** Dispatch a union of two mesh entities. */
  csgUnion: (entityIdA: string, entityIdB: string, deleteSources?: boolean, name?: string, requestId?: string) => MeshOperationSent;
  /** Dispatch subtraction of the second mesh from the first. */
  csgSubtract: (entityIdA: string, entityIdB: string, deleteSources?: boolean, name?: string, requestId?: string) => MeshOperationSent;
  /** Dispatch intersection of two mesh entities. */
  csgIntersect: (entityIdA: string, entityIdB: string, deleteSources?: boolean, name?: string, requestId?: string) => MeshOperationSent;
  /** Dispatch extrusion using the supplied shape parameters. */
  extrudeShape: (shape: string, params: Record<string, unknown>) => void;
  /** Dispatch a lathe mesh from the supplied profile. */
  latheShape: (profile: [number, number][], params: Record<string, unknown>) => void;
  /** Dispatch a procedural array of an entity. */
  arrayEntity: (entityId: string, params: Record<string, unknown>) => void;
  /** Dispatch mesh combination with optional source deletion. */
  combineMeshes: (entityIds: string[], deleteSources?: boolean, name?: string, requestId?: string) => MeshOperationSent;
  /** Update the export UI progress flag. */
  setExporting: (value: boolean) => void;
  /** Select a project and invalidate old project work. */
  setProjectId: (id: string | null) => void;
  /** Trigger the export whose event drives the cloud-save PUT. See {@link saveScene} for `requestId`. */
  saveToCloud: (requestId?: string) => void;
  /** Update the cloud-save status. */
  setCloudSaveStatus: (status: 'idle' | 'saving' | 'storing_files' | 'saved' | 'files_missing' | 'error') => void;
  /** Set the ISO-8601 timestamp of the most recent successful cloud save (PF-540). */
  setLastCloudSave: (timestamp: string) => void;
  /**
   * Apply a built-in game template to the live scene.
   *
   * Resolves with success only after a fresh graph contains the expected
   * entities and their scripts/gameplay components have been attached. Rejected
   * or superseded requests resolve with failure. A timeout also resolves with
   * failure, but does not cancel an accepted engine load: the template then opens
   * later, complete, unless another scene is requested first. Callers must show
   * the returned error.
   *
   * A THROWN dispatch (rethrown, or caught and answered `threw: true` by the
   * editor's dispatcher) resolves with failure AND sets {@link sceneLoadError}
   * with the `ENGINE_LOAD_THREW` reason, like {@link loadScene}: the outgoing
   * scene may be half-despawned, so saving locks until reload (#10202). A
   * clean refusal leaves the outgoing scene intact and sets nothing.
   */
  loadTemplate: (templateId: string, options?: { timeoutMs?: number }) => Promise<TemplateLoadResult>;
  /**
   * Capture the outgoing scene before requesting a switch. Rejection leaves
   * the outgoing scene active; a thrown dispatch locks saving, attempts rollback,
   * and persists the already-captured outgoing data with reload guidance.
   * Prefab rollback is best-effort and a dispatch acceptance is not SCENE_LOADED.
   *
   * @param sceneId Stored scene to activate.
   * @returns Resolves after the accepted switch is recorded or an error is surfaced.
   */
  switchScene: (sceneId: string) => Promise<void>;
  /** Add an empty scene to the project scene list. */
  createNewScene: (name?: string) => void;
  /**
   * Store the open scene in the project's list as it is now, before something takes its place (#10746).
   *
   * @returns `null` once it is stored, or when there is no engine and so no open scene. Otherwise
   *   why not, for the author: then nothing may replace the scene.
   */
  storeOpenScene: () => Promise<string | null>;
  /** Delete a stored project scene when allowed. */
  deleteScene: (sceneId: string) => void;
  /** Persist the live scene first, so duplicating the ACTIVE scene copies its current contents. */
  duplicateScene: (sceneId: string) => Promise<void>;
  /** Choose the scene that the game starts with. */
  setStartScene: (sceneId: string) => void;
  /**
   * Capture a named recovery checkpoint of the whole project (scene.FR-3.OP-02).
   * Reads the live scene back out of the engine first — same guard as switch /
   * duplicate — so the snapshot reflects on-screen work. Returns the new
   * checkpoint, or `null` if the capture failed or storage refused the write.
   */
  createCheckpoint: (label?: string) => Promise<SceneCheckpoint | null>;
  /** List stored recovery checkpoints, newest first. */
  listCheckpoints: () => SceneCheckpoint[];
  /**
   * Restore a checkpoint for this project. Resolves true after the engine
   * confirms the scene and the active save is committed. Failure preserves
   * the previous save and attempts to restore prior unsaved viewport data.
   * checkpointError contains user-facing recovery guidance.
   *
   * Tracks {@link sceneLoadError} on the same terms as {@link loadScene}, with
   * one deliberate refinement: the clear happens ONLY at the SCENE_LOADED-
   * confirmed points (the two `applyCheckpointScene` resolutions), never on a
   * merely-accepted dispatch, because acceptance is not confirmation that the
   * engine applied the scene. A refused or thrown load sets it. The recovery
   * load preserves a throw lockout that was already present when its prior
   * capture was taken: that capture may contain wreckage. A throw during this
   * attempt can be cleared by confirmed recovery of a previously trusted prior.
   * Non-replacing rejections preserve throw provenance across retries; recovery
   * of an untrusted prior capture explicitly restores its original throw lockout.
   *
   * @param checkpointId Stored checkpoint to restore.
   * @param projectSet What to do with the checkpoint's menus, HUDs and dialogue; keeps
   *   both by default (#10571).
   * @returns Whether engine confirmation and active-save commitment succeeded.
   */
  restoreCheckpoint: (checkpointId: string, projectSet?: SetChoice) => Promise<boolean>;
  /** Delete a checkpoint by ID. */
  deleteCheckpoint: (checkpointId: string) => SceneCheckpoint[];
}

/**
 * What a dispatch can answer with. Structurally identical to `CommandResponse`
 * in `@/hooks/useEngine`, restated here so a store slice does not import a hook
 * module (which imports the store back). Only an explicit `success: false` is a
 * rejection — every test double and every pre-PF-1098 caller returns nothing.
 *
 * `threw` is set only by a dispatcher that CAUGHT a throw from the engine call
 * and answered `success: false` instead of rethrowing — which is what the one
 * dispatcher the editor registers (`useEngineEvents`) does. For a
 * scene-replacing command it means the opposite of a rejection: the engine may
 * already have acted (#10202). `dispatchSceneCommand` turns it back into the
 * throw every scene caller's `catch` is written for.
 */
type DispatchResult = { success: boolean; error?: string | undefined; threw?: true } | void;

type SceneDispatcher = (command: string, payload: unknown) => DispatchResult;

let dispatchCommand: SceneDispatcher | null = null;

/**
 * Why the latest `newScene()` answered `false` — see `SceneSlice.newSceneRefusal`.
 * Module state, like `dispatchCommand`, so the method reads the same value off
 * a store snapshot as off the live store.
 */
let lastNewSceneRefusal: NewSceneRefusal | null = null;

/**
 * Why the latest `loadScene()` answered `false` — see `SceneSlice.sceneLoadRefusal`.
 * Module state for the same reason as `lastNewSceneRefusal`.
 */
let lastSceneLoadRefusal: SceneLoadRefusal | null = null;

/**
 * The one scene load that arrived while no engine was attached, held until
 * one is (#10192).
 *
 * The editor page calls `loadScene` with the project's stored scene inside
 * its fetch, BEFORE `EditorLayout` mounts `useEngineEvents` and installs the
 * dispatcher. That load used to return `false` and vanish: nothing re-issued
 * it, so a project opened in a fresh tab showed the engine's starter scene,
 * and the next autosave could write that starter scene over the stored one.
 *
 * Held as a closure over the store that deferred it, so the replay goes
 * through that store's own `loadScene` — audio staging, prefab restore, the
 * music arrangement and the completion mode all land the same way as any
 * other load. Only the LATEST deferred load is kept: a later call describes
 * a later intent and the earlier one would only be overwritten by it.
 */
let deferredSceneLoad: { json: string; replay: () => void } | null = null;

/**
 * True only while `setSceneDispatcher` replays a deferred load. The page that
 * deferred it hydrated the music arrangement from the same scene data at
 * once (the arrangement store is JS-only, so it is editable while the engine
 * is still loading), so the replay must leave the arrangement store alone —
 * re-hydrating it here would silently drop whatever the user changed while
 * waiting for the engine (Sentry review on #10210).
 */
let replayingDeferredSceneLoad = false;

/**
 * Attach the engine command dispatcher and matching scene validator.
 *
 * Attaching replays the load deferred while no engine was present, exactly
 * once (#10192). Detaching (`null`) discards it: a deferred load belongs to
 * the mount that deferred it, and a fresh mount issues its own.
 * @param dispatcher Engine dispatch function, or null when detached.
 * @returns Nothing.
 */
export function setSceneDispatcher(
  dispatcher: ((command: string, payload: unknown) => DispatchResult) | null,
): void {
  dispatchCommand = dispatcher;
  setSceneValidator(dispatcher ? (json) => {
    if (!dispatchCommand) return { valid: false, reason: null };
    const response = dispatchCommand('validate_scene', { json });
    if (response?.success === true) return { valid: true };
    // Keep the engine's own text (it names the field that failed) so the
    // AI `validate_scene` tool can relay it instead of a generic sentence —
    // bounded, because serde_json embeds the whole offending value and this
    // scene may be a stranger's (remix boundary).
    return { valid: false, reason: response?.error == null ? null : boundEngineError(response.error) };
  } : null);
  const pending = deferredSceneLoad;
  deferredSceneLoad = null;
  if (!dispatcher || !pending) return;
  try {
    pending.replay();
  } catch (error) {
    // `loadScene` rethrows a THROWN dispatch after setting the save lockout
    // (#10079). This runs inside the effect that installs the dispatcher, so
    // letting it escape would unmount the editor through its error boundary
    // instead of showing the lockout notice the throw already produced.
    console.error('[Scenes] The deferred scene load threw while the engine attached:', error);
  }
}

/**
 * Whether a scene load is waiting for the engine to attach (#10192).
 * @returns True while a deferred load is held.
 */
export function hasDeferredSceneLoad(): boolean {
  return deferredSceneLoad !== null;
}

/**
 * Drop the scene load waiting for the engine to attach, if any.
 *
 * The page that deferred a load owns it: it calls this from its effect
 * cleanup, so a project abandoned before the engine attached (navigating to
 * another project, or to `/dev`, mid-boot) does not replay into the editor
 * that attaches next — where the next save would write project A's scene
 * over project B's.
 */
export function cancelDeferredSceneLoad(): void {
  deferredSceneLoad = null;
}

/** Options for {@link SceneSlice.loadScene}. */
export interface LoadSceneOptions {
  /** Whether a REJECTION strands the editor (default `true`, see #10056). */
  rejectionStrandsEditor?: boolean;
  /** Whether a THROWN dispatch strands the editor (default `true`, see #10079). */
  strandOnThrow?: boolean;
  /**
   * Hold the load until the engine attaches when no dispatcher is installed
   * yet, and replay it then (#10192). Off by default, and only the editor
   * page's cold open turns it on: every other caller reports a `false` return
   * to its user as a failed load, so queueing that scene would apply a load
   * the UI has already called failed — a file import chosen before WASM
   * finished loading would replace the project scene a moment after the
   * toolbar said it was not loaded. The caller that defers owns the held
   * load and cancels it with {@link cancelDeferredSceneLoad} when it goes
   * away, so it cannot replay into a different editor. It also hydrates the
   * music arrangement from the same scene data itself: the replay leaves the
   * arrangement store alone, so edits made while the engine was loading
   * survive it.
   */
  deferUntilEngineAttaches?: boolean;
  /**
   * What to do with the menus, HUDs and dialogue in the file (#10571). They belong to the
   * project, so what is in the file is one more set of them.
   * - `both` (default), `project`, `incoming`: see `SetChoice`.
   * - `ignore`: the file is a scene of this project, whose set is live already.
   * - `own`: the file IS the project: its stored scene, or its recovery copy.
   */
  projectSet?: SetChoice | 'ignore' | 'own';
  /** The file is this project's recovery copy, so it can be another of its scenes. */
  isRecoveryCopy?: boolean;
  /** Another scene of the project, as it is stored: not a change of the project. */
  isSwitch?: boolean;
}

/**
 * Do something with the stored list of scenes, and tell the author when it is not possible.
 * @returns Whether it was done.
 */
function changeSceneList(change: () => void): boolean {
  try {
    change();
    return true;
  } catch (error) {
    if (error instanceof SceneListError) {
      showPersistentError(error.message, { id: 'scene-list' });
      return false;
    }
    if (error instanceof DOMException) {
      showPersistentError('This browser has no room to store the scenes, so nothing was changed. Free up browser storage, for example with old checkpoints, and try again.', { id: 'scene-list' });
      return false;
    }
    throw error;
  }
}

const OPEN_SCENE_NOT_STORED = 'It could not be stored in this browser. Save the project, then try again.';

/** The stored list, or `null` when this tab must not use it. The author has been told then. */
function openSceneList(projectId: string | null): ReturnType<typeof loadProjectScenes> | null {
  let list: ReturnType<typeof loadProjectScenes> | null = null;
  changeSceneList(() => { list = loadProjectScenes(projectId); });
  return list;
}

/** Outcome of {@link SceneSlice.loadTemplate}. */
export type TemplateLoadResult =
  | { success: true; entityCount: number; skippedEntityIds: string[] }
  | { success: false; error: string };

/**
 * How long to wait for `load_scene` to show up as entities in `sceneGraph`.
 *
 * The engine acknowledges a load synchronously and applies it in a later frame,
 * so there is no response to await — only the resulting state. Overridable per
 * call so tests do not have to sit through the real budget.
 */
export const TEMPLATE_APPLY_TIMEOUT_MS = 10_000;

/**
 * State this slice reads and writes across slice boundaries. A scene load replaces
 * the `ScenePlayData` and `SceneSpriteAnimation` fields, which belong to the slices of
 * each kind of data.
 *
 * Widening the generic is how a slice reaches a neighbour without depending on
 * its whole interface — `createScriptSlice` does the same for `primaryId`.
 */
export type SceneSliceDeps = ScenePlayData & SceneSpriteAnimation & {
  sceneGraph: SceneGraph;
  nodeCount: number;
  /**
   * `spriteSlice.projectType`, the store's mirror of the engine's dimension.
   * `createNewScene` states it in the new scene's `metadata.projectType` so a
   * scene created in a 2D project is a 2D scene (#10227).
   */
  projectType: ProjectType;
  engineMode?: EngineMode;
  setScript: (entityId: string, source: string, enabled: boolean, template?: string) => void;
  setInputPreset: (preset: 'fps' | 'platformer' | 'topdown' | 'racing') => void;
  addGameComponent: (entityId: string, component: GameComponentData) => void;
};

/**
 * Resolve `true` once the expected scene has landed, `false` when it is given up or superseded.
 *
 * The watch is armed BEFORE the command goes out, because a synchronous
 * dispatcher (the test doubles, and a same-frame engine) can finish the load
 * before `dispatchCommand` returns.
 *
 * It has landed when the engine has reported a load and has then sent a graph
 * with every expected entity. Both are needed: the outgoing scene can have the
 * same ids (the same template, opened twice), and SCENE_LOADED arrives while
 * the store still holds the outgoing nodes.
 *
 * The number of entities says nothing. The engine keeps what cannot be deleted,
 * its Main Camera, so there is always more than the template has. Waiting for
 * the exact number made every template time out without its scripts (#10670).
 */
function watchForSceneApplied(
  api: StoreApi<SceneSlice & SceneSliceDeps>,
  expectedEntityIds: readonly string[],
  operationRevision: number,
): { applied: Promise<boolean>; abandon: () => void } {
  const { sceneLoadCount: loadsBefore } = api.getState();
  let nodesAtLoad: SceneGraph['nodes'] | null = null;
  let settle: ((value: boolean) => void) | null = null;
  let unsubscribe: (() => void) | null = null;

  const finish = (value: boolean) => {
    if (!settle) return;
    const resolve = settle;
    settle = null;
    unsubscribe?.();
    resolve(value);
  };

  const applied = new Promise<boolean>((resolve) => {
    settle = resolve;
    unsubscribe = api.subscribe((state) => {
      if (state.sceneOperationRevision !== operationRevision) {
        finish(false);
        return;
      }
      if (state.sceneLoadCount === loadsBefore) return;
      nodesAtLoad ??= state.sceneGraph.nodes;
      if (
        state.sceneGraph.nodes !== nodesAtLoad
        && expectedEntityIds.every((id) => state.sceneGraph.nodes[id] !== undefined)
      ) finish(true);
    });
  });

  return { applied, abandon: () => finish(false) };
}

/** The engine keeps a merge or a cut that is sent during Play until Stop. */
const STOP_FIRST = 'Stop the game first. Shapes can be merged and cut only while you edit.';

/** Without a `requestId` a button sent it, so the author has to see why nothing happens. */
function sendMeshOperation(
  mode: EngineMode | undefined,
  requestId: string | undefined,
  send: (dispatchCommand: SceneDispatcher, id: { requestId?: string }) => DispatchResult,
): MeshOperationSent {
  if (mode && mode !== 'edit') {
    if (!requestId) showError(STOP_FIRST);
    return { success: false, error: STOP_FIRST };
  }
  if (!dispatchCommand) return { success: false, error: 'The engine is not ready yet.' };
  const answer = send(dispatchCommand, requestId ? { requestId } : {});
  if (answer?.success !== false) return { success: true };
  return { success: false, error: answer.error === undefined ? undefined : boundEngineError(answer.error) };
}

/**
 * Give the engine what the author is still typing, script drafts included, before the
 * scene is read out and left (#10643). A draft does not survive the scene it belongs to.
 * @returns Null when there was nothing to commit: then ask for the scene at once, so that
 *   nothing can change it in between.
 */
export function commitEditsBeforeCapture(): Promise<void> | null {
  // The assistant switches scenes too, and must get an answer while the tab is hidden: the
  // export that follows then fails, and nothing is left or lost.
  return applyPendingEdits(dispatchCommand, 'stop');
}

/**
 * Ask the engine to export the active scene. Returns `false` when there is no
 * engine to ask, which `captureActiveScene` reads as "nothing to capture"
 * rather than "asked and got no answer".
 * @param requestId Optional correlation identifier echoed by the export event.
 * @returns Whether export dispatch was accepted; no scene data is returned here.
 * @throws An engine dispatch error.
 */
export function requestSceneExport(requestId?: string): boolean {
  if (!dispatchCommand) return false;
  const result = dispatchCommand('export_scene', requestId ? { requestId } : {});
  return result?.success !== false;
}

/**
 * Fold the live scene into the stored project before a mutation moves off it.
 *
 * Returns `null` when the capture failed — a live scene exists and could not be
 * read, so the caller must abort rather than write a stale copy over it. On
 * `unavailable` there is no live scene to lose, so the project passes through.
 */
function withCapturedScene(project: ProjectScenes, capture: SceneCapture): ProjectScenes | null {
  if (capture.status === 'failed') return null;
  if (capture.status === 'unavailable') return project;
  return saveCurrentSceneData(project, capture.data);
}

let lastSetOutcome: SetOutcome = UNCHANGED;

/** The engine accepted another scene in place of the open one. Unless it is the project's own, the project in the cloud lacks it. */
function noteReplaced(get: () => SceneSlice, set: (partial: Partial<SceneSlice>) => void, isSwitch = false): void {
  if (isSwitch) {
    recoverySceneSwitched();
    return;
  }
  recoverySceneReplaced();
  // Without a project the author still has the file it came from.
  set({ cloudModified: get().projectId !== null });
}

type OpenedSceneSetter = (update: (state: SceneSliceDeps & SceneSlice) => Partial<SceneSliceDeps & SceneSlice>) => void;

/** Replace the per-entity data with that of `scene`, which the engine now has instead of the last one. */
function setOpenedScene(set: OpenedSceneSetter, scene: unknown): void {
  const spriteAnimation = readSpriteAnimationFromSceneData(scene);
  sceneSpriteAnimationOpened(spriteAnimation);
  set((state) => ({ ...readPlayDataFromSceneData(scene), ...spriteAnimation, openedSceneCount: state.openedSceneCount + 1 }));
}

/**
 * Restore the music arrangement carried by a just-loaded scene, or clear it when the
 * scene has none. Without this, `loadScene`/`newScene` left whatever was in that store
 * from the PREVIOUS scene, which then rode along into the new scene's next cloud save
 * (#10058). The game UI and dialogue belong to the project: see `projectSet.ts`.
 * The scripts, components and other per-entity data that Play reads come along (#10563), and so
 * do the sprite animation data and the tilesets (#10559).
 *
 * Call it only once the engine has accepted the scene. After a refusal the last scene is
 * still open, so its data stays. If the engine throws, this does not run either: the store
 * keeps the last scene's data although the engine may hold part of the new one, and saving
 * is locked until a reload, so the mix is never written.
 * @param json Untrusted (AI/chat input, a local file pick, an auto-save entry), so
 * a parse failure clears rather than throws.
 * @param set Writes the per-entity data, which lives in this store.
 * @param keepUserEdits Leave the arrangement alone. The per-entity data
 * is replaced even so: it mirrors the engine, which has just replaced its own copy.
 */
function syncEditorDataFromLoadedScene(
  json: string,
  set: OpenedSceneSetter,
  keepUserEdits = false,
): void {
  sceneAccepted();
  let scene: unknown = null;
  try {
    scene = JSON.parse(json);
  } catch {
    // Read as a scene that has none of them.
  }
  setOpenedScene(set, scene);
  if (keepUserEdits) return;
  useMusicArrangementStore.getState().hydrate(readArrangementFromSceneData(scene));
}

/**
 * Capture the live scene with its prefab registry folded in, ATOMICALLY.
 *
 * The engine export knows nothing about linked instances — they live in the
 * prefab store, not the ECS — so a scene switch/duplicate that only captured
 * the engine scene would drop every instance, override and link the user built
 * (scene.FR-1 N1). The fold itself already happens once, in the SCENE_EXPORTED
 * handler (`hooks/events/transformEvents.ts`), which is the only dispatcher of
 * the `forge:scene-exported` event this capture awaits.
 *
 * This used to ask with NO request id and then fold a SECOND time on the way
 * out, re-reading the live registry. Two reads of one registry either side of
 * an up-to-5s engine round trip are not one fact: an instance of a prefab
 * created inside that window landed in `prefabInstances` from the late read
 * while `prefabDefinitions` still came from the early one, so the saved scene
 * referenced a definition it did not carry and reopening dropped the link.
 * Staging at REQUEST time and letting the single upstream fold consume that
 * snapshot makes instances and their transitive definitions one read, taken
 * before the request goes out — which is precisely what the staging mechanism
 * exists for. Empty registry stages an empty snapshot, and the upstream fold
 * leaves the JSON untouched for one, so instance-free scenes stay
 * byte-identical.
 *
 * The request id is deliberately UN-prefixed: a checkpoint prefix would divert
 * the export past autosave and the panic backup, and a scene switch's capture
 * is a user-facing save that should still tick both.
 */
async function capturePrefabAwareScene(): Promise<SceneCapture> {
  const edits = commitEditsBeforeCapture();
  if (edits) await edits;
  const requestId = newSceneExportRequestId();
  stagePrefabInstancesForExport(requestId, loadPrefabInstances());
  const capture = await captureActiveScene(() => requestSceneExport(requestId));
  // Unconditional: the fold consumes the entry synchronously while dispatching
  // the event this await resolves on, so by here a consumed entry is already
  // gone and discarding is a no-op. What this actually releases is the entry no
  // fold ever reached — no engine, a timeout, an unusable answer, or an engine
  // binary old enough not to echo the id back — which would otherwise sit in
  // the staging map for the rest of the page's life.
  discardStagedPrefabInstancesForExport(requestId);
  return capture;
}

/**
 * Fold the live prefab-instance registry AND the definitions it transitively
 * links into a captured checkpoint scene (scene.FR-1 N1). A checkpoint is a
 * recovery snapshot: without this the engine export it records carries no
 * `prefabInstances`/`prefabDefinitions` at all, so restoring it would silently
 * discard every linked instance and override — and, because the local library
 * may have changed since, embedding the definitions is what lets
 * `restorePrefabInstances` re-resolve those links on restore rather than drop
 * them as dangling. Empty registry is left un-attached so instance-free
 * checkpoints stay byte-identical; `writePrefabDefinitions` also no-ops on an
 * empty definition set.
 */
function withCheckpointPrefabData(scene: SceneFileData): SceneFileData {
  const instances = loadPrefabInstances();
  if (!instances.length) return scene;
  return writePrefabDefinitions(
    writePrefabInstances(scene, instances),
    collectTransitivePrefabDefinitions(instances),
  );
}

/** The prefab-store state a scene-load mutates, snapshotted so it can be rolled back. */
interface PrefabRestoreSnapshot {
  instances: PrefabInstance[];
  prefabs: Prefab[];
}

/**
 * Restore a loaded scene's prefab-instance registry into the prefab store
 * (scene.FR-1 N1) so `PrefabLibraryPanel` and the AI instance commands see the
 * instances the scene was saved with. The registry mirrors the ACTIVE scene, so
 * a scene with no instances (or unparseable JSON) resets it to empty rather than
 * carrying the previous scene's instances forward. Also merges any prefab
 * DEFINITIONS the scene embedded (`readPrefabDefinitions`) into the local
 * library first, so a linked instance from a portable scene (another browser,
 * a remixed project) resolves instead of dangling.
 *
 * Returns a snapshot of BOTH storage keys as they stood BEFORE this call.
 * `loadScene` installs the new state eagerly — before the engine confirms the
 * load, for the same reason audio is staged early — so a caller whose dispatch
 * then REJECTS can pass this to `rollbackPrefabState` and put the previous
 * scene's registry AND library back, rather than leave either one installed
 * over a scene that never actually changed (scene.FR-1 N1 BUG-2/BUG-5): the
 * library snapshot matters too, because `mergeImportedPrefabDefinitions` is
 * NOT part of the rejected dispatch and would otherwise permanently install a
 * foreign scene's definitions even though the engine never loaded it.
 */
function restorePrefabInstances(json: string): PrefabRestoreSnapshot | null {
  const snapshot: PrefabRestoreSnapshot = { instances: loadPrefabInstances(), prefabs: loadPrefabs() };
  try {
    const parsed = JSON.parse(json) as SceneFileData;
    if (parsed.prefabDefinitions !== undefined && !Array.isArray(parsed.prefabDefinitions)) {
      throw new Error('Invalid prefab definitions');
    }
    // Sanitize/bound the embedded definitions through `readPrefabDefinitions`
    // BEFORE merging. That funnel is fail-SOFT on an individual entry (a
    // malformed or oversized definition is dropped, e.g. a prefab snapshot
    // carrying a >256 KiB `script`), so one bad entry no longer rejects the
    // ENTIRE scene load the way passing the raw array to
    // `mergeImportedPrefabDefinitions` did (`prepareImportedDefinitions`
    // returns null on the first `sanitizePrefabDefinition` rejection). The
    // merge still fail-HARD rejects graph-level problems (missing references,
    // cycles); a dropped entry that others depend on surfaces there.
    if (!mergeImportedPrefabDefinitions(readPrefabDefinitions(parsed))) {
      throw new Error('Invalid prefab dependency graph');
    }
    const availableIds = new Set([...loadPrefabs(), ...getBuiltInPrefabs()].map((prefab) => prefab.id));
    // Deleted and otherwise missing sources cannot become dangling scene links.
    savePrefabInstancesToStorage(readPrefabInstances(parsed).filter((instance) => availableIds.has(instance.prefabId)));
  } catch {
    rollbackPrefabState(snapshot);
    return null;
  }
  return snapshot;
}

/**
 * Roll BOTH prefab-store storage keys back to a snapshot `restorePrefabInstances`
 * took. Every one of this function's six call sites sits either inside a
 * `catch` block or right before returning a rejection — none of them expect
 * (or are wrapped to handle) a SECOND exception from the rollback write
 * itself, so a `localStorage.setItem` failure here (quota exceeded, private
 * browsing) must not propagate: that would replace the original, already
 * diagnosed rejection with an unhandled exception loadScene's own callers
 * never see coming. Logged, not silent, so a real storage failure is still
 * visible; the prefab store may be left only partially rolled back.
 */
function rollbackPrefabState(snapshot: PrefabRestoreSnapshot): void {
  // Guarded INDEPENDENTLY so a throw from the instances write does not skip the
  // library rollback. Wrapping both in one `try` let a `localStorage.setItem`
  // failure on the first write abandon the second, leaving a rejected scene's
  // embedded prefab DEFINITIONS installed permanently even though the engine
  // never loaded it (scene.FR-1 N1 BUG-5 / #10079). Each write logs its own
  // failure so a real storage fault is still visible.
  try {
    savePrefabInstancesToStorage(snapshot.instances);
  } catch (error) {
    console.error('[Scenes] Failed to roll back prefab instances; storage may be inconsistent:', error);
  }
  try {
    savePrefabsToStorage(snapshot.prefabs);
  } catch (error) {
    console.error('[Scenes] Failed to roll back prefab library; storage may be inconsistent:', error);
  }
}

/** The open project, and the one whose files the engine holds. A remix has the ids of its original. */
let openProjectId: string | null = null;
let filesOfProject: string | null = null;
/** For a command that opens a scene: the engine drops the files of another project first. */
const forgetOtherFiles = () => (openProjectId === filesOfProject ? {} : { forgetFiles: true });

/**
 * Dispatch a load owned by the current recovery transaction — the shared
 * audio-staging + dispatch primitive `loadScene`, `newScene`'s sibling paths,
 * and checkpoint restoration all go through. Rolls the staged audio back
 * (via the closure `stageSceneAudio` now returns) on an explicit engine
 * rejection or a thrown dispatch error; the CALLER is responsible for its own
 * additional state (the prefab registry/library via
 * `restorePrefabInstances`/`rollbackPrefabState` above), since this primitive
 * only owns the audio stash and the dispatch itself.
 *
 * The scene's completion mode (#9998) is staged alongside the audio for the
 * same reason — `SCENE_LOADED` carries only a name, and it is the boundary that
 * clears the outgoing scene's mode — and rolls back with it. A legacy scene
 * stages `undefined`, which displaces anything a rejected load left behind.
 *
 * `modeOverride` replaces the JSON's mode: a deferred cold-open replay passes
 * the store's CURRENT mode, because the page already hydrated the saved one
 * when it deferred and the user may have changed it while the engine loaded.
 */
function dispatchSceneLoad(
  json: string,
  modeOverride?: { completionMode: CompletionMode | undefined },
): SceneLoadOutcome {
  if (!dispatchCommand) return { accepted: false, error: null };
  const rollbackAudio = stageSceneAudio(json);
  noteSceneTextures(json);
  const rollbackMode = stageSceneCompletionMode(
    modeOverride ? modeOverride.completionMode : readCompletionModeFromSceneJson(json),
  );
  try {
    // A caught throw is a throw: raised inside `dispatchSceneCommand` so the
    // `catch` below, and every caller's, handles both ways a dispatcher can
    // report one (#10202).
    const projectId = openProjectId;
    const response = dispatchSceneCommand(dispatchCommand, 'load_scene', {
      json, ...forgetOtherFiles(),
    });
    if (response?.success === false) {
      rollbackStagedScene(rollbackAudio, rollbackMode);
      // The engine's `error` says what it refused (`Invalid scene file: …
      // missing field …`); it is the only place that text exists, so it
      // rides along for the lockout reason (#10267) — bounded,
      // because serde_json embeds the whole offending value and a remixed
      // scene is a stranger's input; the field-naming head is what survives.
      return { accepted: false, error: response.error == null ? null : boundEngineError(response.error) };
    }
    filesOfProject = projectId;
    return { accepted: true };
  } catch (error) {
    rollbackStagedScene(rollbackAudio, rollbackMode);
    throw error;
  }
}

/**
 * Undo the audio and completion-mode staging a scene dispatch did, after the
 * engine refused it or threw on it.
 *
 * Each closure is guarded on its own, like `rollbackPrefabState`'s two
 * writes: this runs inside a `catch` that is about to rethrow the typed
 * engine error, or right before a refusal is returned, and a rollback that
 * threw would REPLACE that outcome with a plain error — the callers would
 * then report a storage-style failure and set no lockout for an engine throw
 * that did happen (#10202 review). Logged, not silent, and the second
 * rollback still runs when the first fails.
 */
function rollbackStagedScene(rollbackAudio: () => void, rollbackMode: () => void): void {
  try {
    rollbackAudio();
  } catch (error) {
    console.error('[Scenes] Failed to roll back the staged scene audio; the stash may be inconsistent:', error);
  }
  try {
    rollbackMode();
  } catch (error) {
    console.error('[Scenes] Failed to roll back the staged completion mode; the staging may be inconsistent:', error);
  }
}

/** `dispatchSceneLoad`'s answer: adopted, or refused with the engine's own reason (if it gave one). */
type SceneLoadOutcome = { accepted: true } | { accepted: false; error: string | null };

/** The dispatcher caught a throw that carried no message at all. */
const ENGINE_THREW_WITHOUT_MESSAGE = 'the engine call threw without a message';

/** The two commands that replace the whole scene, and so the two whose throw locks saving. */
type SceneReplacingCommand = 'load_scene' | 'new_scene';

/**
 * Dispatch a scene-replacing command and raise `EngineDispatchThrewError` if
 * the engine call threw — however the dispatcher reported it.
 *
 * Two shapes converge here. A dispatcher that RETHROWS (none in production;
 * the #10079 test doubles do) is wrapped, keeping its throw as `cause`. The
 * one the editor registers (`useEngineEvents`) CATCHES the throw and answers
 * `{ success: false, error, threw: true }`, which `rethrowCaughtEngineThrow`
 * converts. Either way, the error that leaves this function is the one typed
 * fact every caller's `catch` narrows on: the engine threw, so `loadScene` /
 * `newScene` / `loadTemplate` / `restoreCheckpoint` have set (or are about to
 * set) the `ENGINE_LOAD_THREW` lockout. A plain `Error` from anywhere OUTSIDE
 * the dispatch call — a `localStorage` write refused under quota, a store
 * subscriber that threw — is NOT wrapped, so no caller can mistake it for an
 * engine failure and tell the user saving is locked when it is not (#10202
 * review).
 *
 * The boundary is the call to `dispatch`, deliberately, and it fails CLOSED.
 * The dispatcher this slice is handed is `editorStore`'s tracked wrapper,
 * which runs its own steps around the engine call — analytics, the Sentry
 * breadcrumb, the payload-size guard, the rejection toast, the adjustment-
 * marker clear — and a throw from one of them is wrapped as an engine throw
 * too, although the engine may not have been reached at all (the step ran
 * before the call) or may have run to completion (it ran after). From here
 * the two cannot be told apart from a `handle_command` that threw after
 * queueing the replacement: all three arrive as "the dispatcher threw". So
 * the lockout is claimed for all of them. A lockout the user clears with a
 * reload is the cheaper mistake; an autosave over a half-applied scene is
 * the one this class exists to prevent (#10202 review, round 2).
 *
 * The text is bounded in both shapes like a rejection's `error` (#10267): it
 * ends up in the lockout notice, a toast and the model's tool result, and the
 * scene it describes may be a stranger's.
 */
function dispatchSceneCommand(
  dispatch: SceneDispatcher,
  command: SceneReplacingCommand,
  payload: unknown,
): DispatchResult {
  let response: DispatchResult;
  try {
    response = dispatch(command, payload);
  } catch (error) {
    throw new EngineDispatchThrewError(
      command,
      boundEngineError(error instanceof Error ? error.message : String(error)),
      { cause: error },
    );
  }
  rethrowCaughtEngineThrow(command, response);
  return response;
}

/**
 * Re-raise a throw the dispatcher caught.
 *
 * `useEngineEvents.dispatchCommand` — the only dispatcher the editor registers
 * — catches a throw from `wasmModule.handle_command` and answers
 * `{ success: false, error, threw: true }`. Read as a clean rejection, that
 * answer took `loadScene`'s `rejectEditor` branch, which
 * `rejectionStrandsEditor: false` (a scene switch, a file import, the
 * `switch_scene` tool) makes a no-op: nothing locked, the tool said the scene
 * was unchanged, and the next autosave could write a half-applied viewport
 * over the stored scene (#10202). The throw is not a refusal: `handle_command`
 * (engine/src/bridge/mod.rs) runs `dispatch`, which queues the `load_scene`,
 * and only then serializes its answer — the step that can fail — and a panic
 * inside a handler surfaces as a throw too.
 *
 * Raising here, inside `dispatchSceneCommand` at the points a scene
 * dispatch's answer is read (`dispatchSceneLoad`, `newScene`, `loadTemplate`),
 * sends the caught throw down the path every caller already has for a
 * dispatcher that rethrows (#10079): `loadScene` locks on `strandOnThrow`,
 * `newScene` and `restoreCheckpoint` lock unconditionally, `switchScene` and
 * the chat handlers tell the user to reload.
 */
function rethrowCaughtEngineThrow(command: SceneReplacingCommand, response: DispatchResult): void {
  if (response?.threw !== true) return;
  throw new EngineDispatchThrewError(
    command,
    response.error == null ? ENGINE_THREW_WITHOUT_MESSAGE : boundEngineError(response.error),
  );
}

/**
 * The lockout reason for a clean `{ success: false }` rejection: the constant
 * sentence, followed by the engine's reason when it gave one, in the plain
 * form `describeSceneRefusal` produces (no repeated `Invalid scene file:`
 * prefix, no serde line/column) — so the person reads WHAT the scene failed
 * on, not only that it failed. The notice that shows this carries the next
 * step (reload, or start a new scene). `isEngineLoadThrewLockout` keys on the
 * THREW prefix, so appending here cannot be mistaken for a throw.
 */
function engineLoadRejectionReason(error: string | null): string {
  return error ? `${ENGINE_LOAD_REJECTION} Details: ${describeSceneRefusal(error)}` : ENGINE_LOAD_REJECTION;
}

/**
 * Create scene actions and initial state for the combined editor Zustand store.
 * @param set Combined-store state updater.
 * @param get Combined-store state reader.
 * @param api Combined-store subscriptions and lifecycle API.
 * @returns Initial scene state and bound actions.
 */
export const createSceneSlice: StateCreator<
  SceneSlice & SceneSliceDeps,
  [],
  [],
  SceneSlice
> = (set, get, api) => ({
  sceneName: 'Untitled',
  newSceneName: null,
  sceneModified: false,
  sceneOperationRevision: 0,
  sceneLoadCount: 0,
  openedSceneCount: 0,
  autoSaveEnabled: true,
  scenes: [],
  activeSceneId: null,
  sceneSwitching: false,
  sceneTransition: { active: false, config: null, targetScene: null, transitionId: null },
  defaultTransition: DEFAULT_TRANSITION,
  terrainData: {},
  isExporting: false,
  projectId: null,
  projectRevision: 0,
  checkpointBusy: false,
  checkpointError: null,
  cloudSaveStatus: 'idle',
  lastCloudSave: null,
  sceneLoadError: null,

  saveScene: (requestId) => {
    // A rejected load leaves the engine holding something that is NOT this
    // project's scene. Every persistence consumer downstream of the resulting
    // SCENE_EXPORTED event (localStorage autosave, the IndexedDB cache, the
    // sessionStorage panic backup, the cloud PUT) writes whatever JSON comes
    // back, so refusing to ASK is what keeps an empty scene from overwriting
    // the project's stored `sceneData` (#10056).
    if (get().sceneLoadError) return;
    // Built conditionally rather than `{ requestId }`: the engine validates a
    // `requestId` key that is present, and an explicit `undefined` can survive
    // as `null` depending on how the payload is marshalled.
    if (dispatchCommand) dispatchCommand('export_scene', requestId ? { requestId } : {});
  },
  loadScene: (json, opts) => {
    // Whether a REJECTION should strand the editor. Default `true` keeps the
    // cold-open contract and every direct caller that has no trustworthy scene
    // to fall back on; a caller loading over an intact outgoing scene passes
    // `false` so its rejection surfaces a toast without locking saving (#10056).
    const strandOnReject = opts?.rejectionStrandsEditor ?? true;
    // A THROWN dispatch strands the editor even when a clean rejection would
    // not: a throw can leave the outgoing scene despawned mid-apply, so the
    // viewport is untrustworthy and saving must lock regardless of
    // `rejectionStrandsEditor` (#10079). Defaults on independently.
    const strandOnThrow = opts?.strandOnThrow ?? true;
    // Each refusal below records its cause for `sceneLoadRefusal()`; `true`, a
    // throw and a missing engine leave it null.
    lastSceneLoadRefusal = null;
    const setLockout = (reason: string) => set({ sceneLoadError: { reason, at: Date.now() } });
    const rejectEditor = (reason: string, refusal: SceneLoadRefusal) => {
      // Recorded on EVERY refusal, lockout or not: a caller that opted out of
      // the lockout still needs the cause to tell the person.
      lastSceneLoadRefusal = refusal;
      // A non-replacing rejection cannot make a previously wrecked viewport
      // trustworthy or downgrade the provenance used by checkpoint retries.
      if (strandOnReject && !isEngineLoadThrewLockout(get().sceneLoadError)) setLockout(reason);
    };
    // The engine reveals a loaded scene's audio one selection at a time
    // (`emit_audio_on_selection`), and SCENE_LOADED carries only a name — so
    // this JSON is the only chance to know what the scene sounds like. Staged
    // here (inside `dispatchSceneLoad`), claimed by the SCENE_LOADED handler.
    //
    // Inside the guard: with no dispatcher the engine never loads and never
    // emits SCENE_LOADED, so a stash written here would sit until whatever
    // scene loads next claimed another scene's sounds. Staging only alongside
    // the dispatch keeps the stash and the pending load a single fact.
    //
    // `sceneLoadError` is deliberately NOT set here. No dispatcher means the
    // load is DEFERRED, not rejected — the editor page calls this before
    // `EditorLayout` (and therefore `useEngineEvents`' `setCommandDispatcher`)
    // has mounted, so every healthy cold open takes this branch. Flagging it
    // would put an error banner on a working editor and block its saves.
    //
    // Deferred means HELD, not dropped: `setSceneDispatcher` replays this
    // exact call once the engine attaches (#10192), with the same options,
    // so a rejection then strands the editor the same way a live one would.
    // Only a caller that asked for it (`deferUntilEngineAttaches`) is held;
    // an interactive load that answers `false` to its UI is simply not done,
    // because that UI reports `false` as a failure and must not be
    // contradicted by a load that lands later.
    if (!dispatchCommand) {
      if (opts?.deferUntilEngineAttaches) {
        deferredSceneLoad = {
          json,
          replay: () => {
            replayingDeferredSceneLoad = true;
            try {
              get().loadScene(json, opts);
            } finally {
              replayingDeferredSceneLoad = false;
            }
          },
        };
      }
      return false;
    }
    // Restore the scene's linked prefab instances (and merge its embedded
    // definitions) into the prefab store before the engine load. Done
    // alongside the dispatch for the same reason audio is: with no
    // dispatcher the engine never loads, so mutating the store here would
    // desync it from what is actually rendered.
    const { projectSet = 'both' } = opts ?? {};
    const joins = projectSet !== 'ignore' && projectSet !== 'own';
    // `json` must have its scripts turned off by now when it is a stranger's (`fileScripts.ts`),
    // because the plan rewrites the file and what it returns is what gets loaded.
    const plan = joins ? planFileSet(json, projectSet, get(), opts?.isRecoveryCopy ? 'recovery' : 'file') : null;
    if (joins && plan === null) {
      rejectEditor(UNREADABLE_LOAD_REJECTION, { kind: 'unreadable' });
      return false;
    }
    const sceneJson = plan?.json ?? json;
    const snapshot = restorePrefabInstances(sceneJson);
    if (!snapshot) {
      rejectEditor(PREFAB_LOAD_REJECTION, { kind: 'prefab_invalid' });
      return false;
    }
    let outcome: SceneLoadOutcome;
    try {
      // A deferred replay keeps the mode the page hydrated at deferral time
      // (and any edit made since) — same rule as the arrangement below.
      outcome = dispatchSceneLoad(
        sceneJson,
        replayingDeferredSceneLoad ? { completionMode: get().sceneGraph.completionMode } : undefined,
      );
    } catch (error) {
      // Set the lockout on `strandOnThrow`, NOT `strandOnReject`: a caller that
      // treats a clean rejection as non-stranding (a switch/import over an
      // intact scene) still needs a throw to lock saving, because a throw can
      // have wrecked the very scene it was falling back on (#10079). And only
      // for the ENGINE throwing: `dispatchSceneCommand` is the sole raiser of
      // the typed error, and anything else that could escape left the
      // engine's scene exactly as it answered, so a lockout would be a false
      // claim the caller then repeats to the user (#10202). Set FIRST, before
      // any rollback, as `loadTemplate` does: the lockout is the one thing
      // this branch must not skip, and nothing that runs after it may be
      // allowed to stand in its way (#10202 review, round 2).
      if (strandOnThrow && error instanceof EngineDispatchThrewError) setLockout(`${ENGINE_LOAD_THREW} ${error.message}`);
      // `dispatchSceneLoad` already rolled its own (audio, mode) state back;
      // the prefab registry/library are this caller's state, so they roll
      // back here before the error propagates (scene.FR-1 N1 BUG-2/BUG-5).
      // Guarded inside, so a refused storage write cannot replace the typed
      // error on its way out. A thrown dispatch error is a harder failure
      // than an explicit `{success:false}` rejection, so it is rethrown rather
      // than folded into the boolean contract — callers that need to
      // distinguish it (`restoreCheckpoint`'s own recovery flow) rely on
      // exactly this.
      rollbackPrefabState(snapshot);
      throw error;
    }
    if (!outcome.accepted) {
      // The engine never adopted the incoming scene — the scene still on
      // screen is the previous one, so its instance registry AND its prefab
      // LIBRARY must both come back (scene.FR-1 N1 BUG-2/BUG-5): the merge
      // above is not itself part of the rejected dispatch, so without this
      // a rejected scene's embedded definitions would install permanently,
      // and the next save would persist the wrong instances onto the scene
      // that is actually still active.
      rollbackPrefabState(snapshot);
      // An empty reason words as ENGINE_GAVE_NO_DETAIL; record it as no
      // reason, so the caller's own "gave no reason" sentence is used instead
      // of "Details: The engine gave no further detail."
      const details = outcome.error ? describeSceneRefusal(outcome.error) : null;
      rejectEditor(engineLoadRejectionReason(outcome.error), {
        kind: 'engine_refused',
        details: details === ENGINE_GAVE_NO_DETAIL ? null : details,
      });
      return false;
    }
    // A rejected request must not invalidate an unrelated recovery operation.
    // Clearing `sceneLoadError` here is the ONLY way saving comes back after a
    // rejection: the engine has now accepted a scene, so serializing it is
    // once again describing the project rather than overwriting it.
    set((state) => ({ sceneOperationRevision: state.sceneOperationRevision + 1, sceneLoadError: null }));
    // A refusal toast from an earlier load says "the current scene is
    // unchanged", which stops being true here, whichever caller loaded.
    clearSceneLoadRefusal();
    // Swap in this scene's own arrangement (or clear it) — see
    // `syncEditorDataFromLoadedScene` (#10058). A deferred replay is the one
    // exception: its caller hydrated from this same data when it deferred,
    // and the user may have edited the arrangement since. The same goes for the
    // project's menus, HUDs and dialogue.
    lastSetOutcome = plan?.outcome ?? UNCHANGED;
    syncEditorDataFromLoadedScene(sceneJson, set, replayingDeferredSceneLoad);
    if (!replayingDeferredSceneLoad) {
      plan?.commit();
      if (projectSet === 'own') takeFileSet(json);
      if (opts?.isRecoveryCopy) adoptOpenScene(json, get().projectId, get().setScenes);
    }
    // Only the editor page opens the project, and only it asks for a deferred load.
    if (!opts?.deferUntilEngineAttaches) noteReplaced(get, set, opts?.isSwitch);
    return true;
  },
  newScene: (opts) => {
    // Each `false` below records its reason for `newSceneRefusal()`; `true`
    // and a throw leave it null (a throw is not a refusal).
    lastNewSceneRefusal = null;
    if (!dispatchCommand) {
      // No engine to change scenes at all — the scene, and therefore its
      // registry, is unchanged. Clearing here (as the dispatched path below
      // does) would describe a scene that never actually went empty
      // (scene.FR-1 N1 BUG-4).
      lastNewSceneRefusal = 'engine_not_attached';
      return false;
    }
    // new_scene emits SCENE_LOADED too. Anything staged by a load the engine
    // rejected would otherwise be adopted by this empty scene.
    const rollbackAudio = clearStagedSceneAudio();
    // Same handoff for the completion mode (#9998): the caller's mode for the
    // empty scene, or nothing (legacy `win`) — never a rejected load's leftover.
    const rollbackMode = opts?.completionMode === undefined
      ? clearStagedSceneCompletionMode()
      : stageSceneCompletionMode(opts.completionMode);
    const previousInstances = loadPrefabInstances();
    // The new scene has no linked instances of its own — leaving the outgoing
    // scene's registry in place would attach its instances to this empty
    // scene on the next save (scene.FR-1 N1 BUG-1). Cleared BEFORE dispatch,
    // mirroring `restorePrefabInstances`' "install eagerly, roll back on
    // rejection" contract: `new_scene` also emits SCENE_LOADED, so the
    // registry must already describe the empty scene the instant that event
    // could land.
    try {
      savePrefabInstancesToStorage([]);
    } catch (error) {
      // The registry could not be cleared, so `new_scene` must not go out:
      // the command emits SCENE_LOADED, and the outgoing scene's instances
      // would attach to the empty scene on the next save (BUG-1). Nothing was
      // asked of the engine, so the scene on screen is unchanged and this is
      // a REFUSAL — `false`, like `loadScene`'s own failed registry write —
      // not a throw. Escaping as a plain error put it through every caller's
      // `catch`, which reported an engine failure and a save lockout that did
      // not exist (#10202 review). Logged, so a real storage fault is visible.
      console.error('[Scenes] Refusing to create a new scene: the prefab-instance registry could not be cleared first:', error);
      rollbackStagedScene(rollbackAudio, rollbackMode);
      lastNewSceneRefusal = 'registry_not_cleared';
      return false;
    }
    // Put the outgoing scene's registry back. Guarded like every other
    // rollback write: a storage failure here must not replace the refusal, or
    // the typed engine error, with a plain throw the callers would misreport
    // (#10202 review); the registry may be left cleared under the intact scene.
    const restoreRegistry = (after: string) => {
      try {
        savePrefabInstancesToStorage(previousInstances);
      } catch (rollbackError) {
        console.error(`[Scenes] Failed to restore prefab instances after ${after}; storage may be inconsistent:`, rollbackError);
      }
    };
    let response: DispatchResult;
    try {
      // Same conversion as `dispatchSceneLoad` (#10202): the `catch` below is
      // the lockout path for a thrown `new_scene`, however it was reported.
      // The `try` wraps the dispatch ALONE. Anything that runs once the engine
      // has accepted sits below it, so a failure there is not mistaken for the
      // engine throwing and does not undo state that now describes the empty
      // scene the engine holds (#10202 review, round 2).
      response = dispatchSceneCommand(dispatchCommand, 'new_scene', forgetOtherFiles());
    } catch (error) {
      // Mirrors `loadScene`'s `strandOnThrow` default (Sentry, #10079): a
      // THROWN `new_scene` dispatch can have despawned the outgoing scene
      // mid-apply, same as a thrown `load_scene`, so the viewport can no
      // longer be trusted and saving must lock until reload. Both
      // `switchScene` (above) and its chat-handler mirror
      // `sceneManagementHandlers.switch_scene` fall back to calling this
      // function when the target scene's stored `data` is null, and both
      // already assume — and TELL THE USER — that saving is locked when this
      // throws. Before this fix that was false: no lockout was ever set on
      // this path, so autosave could silently overwrite the previous scene
      // with the wrecked engine viewport's corrupted state. Only the ENGINE
      // throwing locks: `dispatchSceneCommand` is the sole raiser of the
      // typed error, and the callers' narrowing relies on a plain error
      // meaning no lockout (#10202 review). Set FIRST, so it stands whatever
      // the rollbacks below do.
      if (error instanceof EngineDispatchThrewError) {
        set({ sceneLoadError: { reason: `${ENGINE_LOAD_THREW} ${error.message}`, at: Date.now() } });
      }
      rollbackStagedScene(rollbackAudio, rollbackMode);
      restoreRegistry('new-scene failure');
      throw error;
    }
    if (response?.success === false) {
      rollbackStagedScene(rollbackAudio, rollbackMode);
      // The engine never accepted the new scene — the scene on screen is
      // unchanged, so its registry must come back rather than stay cleared
      // out from under it (scene.FR-1 N1 BUG-4).
      restoreRegistry('the engine refused a new scene');
      lastNewSceneRefusal = 'engine_refused';
      return false;
    }
    // What is imported into it belongs to this project, so its next load must keep that.
    filesOfProject = openProjectId;
    // From here the engine holds (or is about to apply) the empty scene, and
    // the cleared registry, the dropped audio stash and the staged mode all
    // describe it correctly. A throw below — a store subscriber, the
    // arrangement store — is a plain error for the caller to report as one;
    // rolling the registry back to the OUTGOING scene's instances here would
    // attach them to the empty scene on the next save (BUG-1 again).
    //
    // An empty scene the user asked for deliberately IS a trustworthy scene,
    // so this is a recovery route out of a rejected load: saving is allowed
    // again from here (#10056). A REJECTED new_scene leaves any existing
    // `sceneLoadError` standing, because the untrustworthy scene is still up.
    set((state) => ({ sceneOperationRevision: state.sceneOperationRevision + 1, sceneLoadError: null }));
    clearSceneLoadRefusal();
    // A blank scene has no saved arrangement — clear whatever the previous
    // scene left behind (#10058).
    // The menus, HUDs and dialogue belong to the project, and stay (#10571).
    useMusicArrangementStore.getState().hydrate(null);
    sceneAccepted();
    setOpenedScene(set, null);
    noteReplaced(get, set, opts?.isSwitch);
    return true;
  },
  newSceneRefusal: () => lastNewSceneRefusal,
  sceneLoadRefusal: () => lastSceneLoadRefusal,
  sceneSetOutcome: () => lastSetOutcome,
  isEngineAttached: () => dispatchCommand !== null,
  setSceneName: (name) => set({ sceneName: name }),
  renameOpenScene: (name) => {
    const { projectId, activeSceneId } = get();
    if (activeSceneId !== null) {
      const list = openSceneList(projectId);
      if (!list) return false;
      const project = renameScene(list, activeSceneId, name);
      if (!changeSceneList(() => saveProjectScenes(project, projectId))) return false;
      get().setScenes(toSceneList(project), project.activeSceneId);
    }
    set({ sceneName: name, newSceneName: name, sceneModified: true });
    return true;
  },
  cloudModified: false,
  openSceneModified: false,
  setSceneModified: (modified) => set({ sceneModified: modified }),
  setCloudModified: (modified) => set({ cloudModified: modified }),
  setOpenSceneModified: (modified) => set({ openSceneModified: modified }),
  setAutoSaveEnabled: (enabled) => set({ autoSaveEnabled: enabled }),
  setScenes: (scenes, activeId) => set({ scenes, activeSceneId: activeId }),
  setSceneSwitching: (switching) => set({ sceneSwitching: switching }),
  startSceneTransition: async (targetScene, configOverride) => {
    const state = get();

    // Validate target scene exists
    const targetExists = state.scenes.find(s => s.name === targetScene || s.id === targetScene);
    if (!targetExists) {
      console.error(`Scene "${targetScene}" not found`);
      return;
    }

    const config = { ...state.defaultTransition, ...(configOverride ?? {}) };
    // Use a per-call ID so concurrent calls don't clobber each other.
    const transitionId = crypto.randomUUID();
    set({ sceneTransition: { active: true, config, targetScene, transitionId } });
    await new Promise(resolve => setTimeout(resolve, config.duration));
    // Only clear if this specific transition is still the active one.
    if (get().sceneTransition.transitionId === transitionId) {
      set({ sceneTransition: { active: false, config: null, targetScene: null, transitionId: null } });
    }
  },
  setDefaultTransition: (config) => {
    const state = get();
    set({ defaultTransition: { ...state.defaultTransition, ...config } });
  },
  spawnTerrain: (terrainData, name) => {
    // Mirror of `spawnEntity`: generate the id client-side and hand it to the
    // engine, which overrides the spawned entity's EntityId to match (a
    // malformed value is ignored engine-side and falls back to a generated
    // UUID, so the returned id would be wrong — hence `crypto.randomUUID()`
    // and nothing else). Only return an id when the command actually went out;
    // returning one while `dispatchCommand` is null would be a phantom
    // reference that every follow-up command targets in vain.
    if (!dispatchCommand) return undefined;
    const id = crypto.randomUUID();
    // `id` and `name` stay AFTER the spread on purpose: `terrainData` can carry
    // LLM-authored keys, and an `id` inside it must never be able to override
    // the one generated here (the returned id would then name no entity).
    dispatchCommand('spawn_terrain', { ...(terrainData ?? {}), id, name });
    return id;
  },
  updateTerrain: (entityId, terrainData) => {
    if (dispatchCommand) dispatchCommand('update_terrain', { entityId, ...terrainData });
  },
  sculptTerrain: (entityId, position, radius, strength) => {
    if (dispatchCommand) dispatchCommand('sculpt_terrain', { entityId, position, radius, strength });
  },
  setTerrainData: (entityId, data) => {
    set(state => ({ terrainData: { ...state.terrainData, [entityId]: data } }));
  },
  csgUnion: (entityIdA, entityIdB, deleteSources, name, requestId) =>
    sendMeshOperation(get().engineMode, requestId, (dispatchCommand, id) =>
      dispatchCommand('csg_union', { entityIdA, entityIdB, deleteSources, name, ...id })),
  csgSubtract: (entityIdA, entityIdB, deleteSources, name, requestId) =>
    sendMeshOperation(get().engineMode, requestId, (dispatchCommand, id) =>
      dispatchCommand('csg_subtract', { entityIdA, entityIdB, deleteSources, name, ...id })),
  csgIntersect: (entityIdA, entityIdB, deleteSources, name, requestId) =>
    sendMeshOperation(get().engineMode, requestId, (dispatchCommand, id) =>
      dispatchCommand('csg_intersect', { entityIdA, entityIdB, deleteSources, name, ...id })),
  extrudeShape: (shape, params) => {
    if (dispatchCommand) dispatchCommand('extrude_shape', { shape, ...params });
  },
  latheShape: (profile, params) => {
    if (dispatchCommand) dispatchCommand('lathe_shape', { profile, ...params });
  },
  arrayEntity: (entityId, params) => {
    if (dispatchCommand) dispatchCommand('array_entity', { entityId, ...params });
  },
  combineMeshes: (entityIds, deleteSources, name, requestId) =>
    sendMeshOperation(get().engineMode, requestId, (dispatchCommand, id) =>
      dispatchCommand('combine_meshes', { entityIds, deleteSources, name, ...id })),
  setExporting: (value) => set({ isExporting: value }),
  setProjectId: (id) => {
    openProjectId = id;
    if (get().projectId === id) return;
    set({ projectId: id, projectRevision: get().projectRevision + 1, scenes: [], activeSceneId: null, checkpointError: null, cloudModified: false, openSceneModified: false });
  },
  saveToCloud: (requestId) => {
    // Same refusal as `saveScene`, and the one that matters most: this path
    // PUTs straight over the project's stored `sceneData` (#10056).
    if (get().sceneLoadError) return;
    // Cloud save is orchestrated externally via SceneToolbar which listens for
    // the forge:scene-exported window event to obtain the scene JSON. This
    // action triggers the engine export; SceneToolbar is responsible for calling
    // setCloudSaveStatus and setLastCloudSave on completion (PF-540).
    if (dispatchCommand) {
      dispatchCommand('export_scene', requestId ? { requestId } : {});
    }
  },
  setCloudSaveStatus: (status) => set({ cloudSaveStatus: status }),
  setLastCloudSave: (timestamp) => set({ lastCloudSave: timestamp }),
  loadTemplate: async (templateId, options) => {
    if (!dispatchCommand) {
      return { success: false, error: 'The engine is not ready yet — try again in a moment.' };
    }

    let operationRevision = get().sceneOperationRevision + 1;
    set({ sceneOperationRevision: operationRevision });
    const supersededResult: TemplateLoadResult = {
      success: false,
      error: 'Another scene was requested before this template finished loading.',
    };

    // Dynamic so the registry and its eleven lazily-imported scene files stay
    // out of the store bundle, and so nothing in `@/data/templates` is reachable
    // from a module an API route pulls in.
    const { loadTemplate: readTemplate } = await import('@/data/templates');
    let template;
    try {
      template = await readTemplate(templateId);
    } catch (error) {
      return {
        success: false,
        error: `Could not read template "${templateId}": ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    // Importing a template yields to other scene operations. An older request
    // must not replace the registry or queue a load over the newer scene.
    if (get().sceneOperationRevision !== operationRevision) return supersededResult;
    if (!dispatchCommand) {
      return { success: false, error: 'The engine is not ready yet — try again in a moment.' };
    }
    // A registry miss returns null. Reporting that as success is exactly the
    // bug this action had: the gallery closed and the chat handler said
    // "Loaded template" for an id that names nothing.
    if (!template) return { success: false, error: `Unknown template: ${templateId}` };

    const { sceneJson: templateJson, entityCount, skippedEntityIds } = buildTemplateSceneFile(template);
    if (entityCount === 0) {
      return {
        success: false,
        error: `Template "${templateId}" contains no entities the engine can spawn.`,
      };
    }
    // A template with menus or dialogue of its own adds them to the project's (#10571).
    const setPlan = planFileSet(templateJson, 'both', get());
    const sceneJson = setPlan?.json ?? templateJson;

    const skipped = new Set(skippedEntityIds);
    const expectedEntityIds = template.sceneData.entities
      .filter((entity) => !skipped.has(entity.entityId))
      .map((entity) => entity.entityId);
    // Imports can yield to a new checkpoint capture. Invalidate that recovery
    // immediately before dispatch, while retaining this template's ownership.
    operationRevision += 1;
    set({ sceneOperationRevision: operationRevision });
    const { applied, abandon } = watchForSceneApplied(
      api,
      expectedEntityIds,
      operationRevision,
    );

    // Staged for the SCENE_LOADED handler, same contract as `loadScene`.
    // `stageSceneAudio` REPLACES the stash rather than adding to it, so this
    // also displaces anything a previous rejected load left armed — the reason
    // it runs even though no template currently declares audio. The accepted
    // stash remains armed across a timeout because the queued load may still
    // emit SCENE_LOADED.
    const rollbackSceneAudio = stageSceneAudio(sceneJson);
    // And the completion mode (#9998), same contract: a template without one
    // stages the legacy `win` and displaces a rejected load's leftover. Rolled back together with the audio on every refusal below.
    const rollbackMode = stageSceneCompletionMode(readCompletionModeFromSceneJson(sceneJson));
    // Guarded like `dispatchSceneLoad`'s: a rollback that threw would turn a
    // refusal, or the typed engine error, into a plain rejection of this
    // promise (#10202 review, round 2).
    const rollbackAudio = () => rollbackStagedScene(rollbackSceneAudio, rollbackMode);
    // Same registry handling as `loadScene` (scene.FR-1 N1) — this used to
    // dispatch `load_scene` directly and never touch the prefab-instance
    // registry at all, so the OUTGOING scene's instances rode along into the
    // template. A template's freshly-built `sceneJson` carries no
    // `prefabInstances`, so this clears the registry outright. Only a rejected
    // dispatch can restore the outgoing registry: a timeout cannot cancel a
    // load that the engine has already queued.
    const snapshot = restorePrefabInstances(sceneJson);
    if (!snapshot) {
      abandon();
      rollbackAudio();
      return { success: false, error: 'The template contains invalid prefab metadata.' };
    }
    let response: DispatchResult;
    try {
      // A caught throw is a throw, same as `dispatchSceneLoad` (#10202).
      response = dispatchSceneCommand(dispatchCommand, 'load_scene', { json: sceneJson, ...forgetOtherFiles() });
    } catch (error) {
      // A THROWN load can have despawned the outgoing scene mid-apply, so the
      // viewport can no longer be trusted and saving locks until reload — the
      // same lockout `loadScene` and `newScene` set on their throw paths
      // (#10079, #10202). Set first, so it stands even if a rollback below
      // throws. A clean refusal (next branch) leaves the outgoing scene
      // intact and locks nothing.
      //
      // The `try` wraps `dispatchSceneCommand` alone, and that function raises
      // nothing but the typed error (any throw from the dispatcher is wrapped
      // into it), so no other error can arrive here: the `instanceof` is the
      // statement of that invariant, not a branch. Should it ever fail — the
      // `try` widened over the staging or registry code, the chokepoint's
      // contract changed — the error propagates after cleanup instead of
      // being dressed in a message this branch never set a lockout for. A
      // `sceneActionFailedMessage` fallback used to sit here; it was
      // unreachable, and a reader took it for a path (#10202 review, round 2).
      const threw = error instanceof EngineDispatchThrewError ? error : null;
      if (threw) set({ sceneLoadError: { reason: `${ENGINE_LOAD_THREW} ${threw.message}`, at: Date.now() } });
      abandon();
      rollbackAudio();
      rollbackPrefabState(snapshot);
      if (!threw) throw error;
      return { success: false, error: engineThrewMessage(`Could not load template "${templateId}"`, threw) };
    }
    if (response && response.success === false) {
      abandon();
      rollbackAudio();
      rollbackPrefabState(snapshot);
      return {
        success: false,
        error: response.error ?? `The engine refused to load template "${templateId}".`,
      };
    }

    filesOfProject = openProjectId;
    // Now, not after the wait below: an accepted template can still land after this
    // gives up on it, and must not land under the last scene's music (#10557).
    syncEditorDataFromLoadedScene(sceneJson, set);
    setPlan?.commit();
    noteReplaced(get, set);

    /** Runs once the engine has the template, also when that takes longer than anyone waits (#10670). */
    const finish = () => {
      // The engine has adopted a scene the editor built, so whatever rejection
      // preceded this no longer describes the viewport — same clear as
      // `loadScene`'s accepted path, and the reason a template load is a way out
      // of a rejected scene rather than a banner that never leaves (#10056).
      set({ sceneLoadError: null });

      // Only now that the entities exist can anything be attached to them.
      // Scripts and game components are not in the template's scene JSON, so they go
      // through the store's own actions, which send them to the engine as well.
      const state = get();
      for (const entity of template.sceneData.entities) {
        if (skipped.has(entity.entityId)) continue;
        for (const component of buildTemplateGameComponents(entity)) {
          state.addGameComponent(entity.entityId, component);
        }
      }
      for (const [entityId, script] of Object.entries(template.scripts)) {
        if (skipped.has(entityId)) continue;
        state.setScript(entityId, script.source, script.enabled);
      }
      // NO GENRE PRESET IS APPLIED. Loading a template used to call
      // `setInputPreset(template.inputPreset)`, which replaced the scene's whole
      // action map with one genre's handful of bindings — and after presets became
      // additive it was worse, not better: `fps` defines `move_forward` and
      // `move_right` as AXES under the same names the defaults use for digital
      // actions, so merging it left `move_forward` answering true for W *or* S
      // while digital `move_backward` answered for S alone. The shooter's
      // `dz -= SPEED` and `dz += SPEED` then cancelled, and backward movement was
      // dead — the very failure this work exists to remove, reintroduced by the
      // template's own genre label.
      //
      // A template needs nothing a preset provides: every action its scripts name
      // is in `InputMap::default()`, which `inputActionConformance` enforces. A
      // template that wants an action of its own declares it in
      // `sceneData.inputBindings`, which `templateSceneFile` now carries through.
    };

    let timer: ReturnType<typeof setTimeout> | undefined;
    const isLate = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), options?.timeoutMs ?? TEMPLATE_APPLY_TIMEOUT_MS); });
    // Attached to `applied` itself, so that it is complete before anyone who waits goes on.
    const finished = applied.then((didApply) => {
      if (!didApply || get().sceneOperationRevision !== operationRevision) return false;
      finish();
      return true;
    });
    const outcome = await Promise.race([finished, isLate]);
    clearTimeout(timer);
    if (outcome === 'late') {
      return {
        success: false,
        error: 'The template is taking longer than usual. It opens by itself when the engine is ready. If nothing happens, reload the page and choose it again.',
      };
    }
    return outcome ? { success: true, entityCount, skippedEntityIds } : supersededResult;
  },
  // PF-1097: these four used to dispatch `switch_scene` / `create_scene` /
  // `delete_scene` / `duplicate_scene`. The engine rejects all four by design —
  // multi-scene management is JS-side — and single dispatch returns void, so every
  // Scene Browser control was silently inert. They now go through sceneManager,
  // mirroring `lib/chat/handlers/sceneManagementHandlers`, and dispatch only
  // commands the engine actually implements.
  // PF-1100: both of these capture the live scene first. `saveCurrentSceneData`
  // had no production caller at all, so every scene's `data` stayed null forever
  // — switching away discarded the outgoing scene's work AND loaded nothing back.
  switchScene: async (sceneId) => {
    if (!dispatchCommand) return;
    // Capturing here would export the engine's scene and `saveCurrentSceneData`
    // it over the OUTGOING scene's stored data — and `captureActiveScene` uses
    // an un-prefixed request id, so the export also ticks autosave and the
    // panic backup. After a rejected load that scene is not the project's, so
    // refuse rather than persist it (#10056).
    const switchLoadError = get().sceneLoadError;
    if (switchLoadError) {
      console.error(`[Scenes] Refusing to switch scenes: ${switchLoadError.reason}`);
      return;
    }
    const captured = await capturePrefabAwareScene();
    if (!dispatchCommand) return;
    const list = openSceneList(get().projectId);
    if (!list) return;
    const project = withCapturedScene(list, captured);
    if (!project) {
      console.error(
        `[Scenes] Refusing to switch scenes: ${captured.status === 'failed' ? captured.reason : ''} ` +
          'Switching now would discard unsaved work in the current scene.'
      );
      return;
    }
    const result = switchSceneIn(project, sceneId);
    if ('error' in result) return;
    // Before the engine lets go of the scene: it can be impossible to store what was captured.
    if (!changeSceneList(() => saveProjectScenes(project, get().projectId))) return;
    let accepted: boolean;
    try {
      accepted = result.sceneToLoad
        // `strandOnThrow: true` (the default, restated for the reader) is what
        // makes the catch below honest: a clean rejection leaves the outgoing
        // scene intact and non-stranding, but a THROWN dispatch sets
        // `sceneLoadError(ENGINE_LOAD_THREW)` so saving locks over the wrecked
        // viewport rather than being folded into a no-op (#10079). `newScene()`
        // sets the same lockout on its own throw path, so both branches below
        // leave saving locked identically (#10079 follow-up, Sentry).
        ? get().loadScene(JSON.stringify(result.sceneToLoad), { rejectionStrandsEditor: false, strandOnThrow: true, projectSet: 'ignore', isSwitch: true })
        : get().newScene({ isSwitch: true });
    } catch (error) {
      // `loadScene`/`newScene` attempted audio and prefab registry rollback
      // before rethrowing; prefab storage restoration is best-effort — and
      // for an ENGINE throw (`EngineDispatchThrewError`) both have already
      // set `sceneLoadError(ENGINE_LOAD_THREW)`, so every save path is now
      // locked and the toast says so. Anything else that escaped them set no
      // lockout, so it is reported as the plain failure it is — never as an
      // engine error (#10202 review). What neither can roll back is this
      // function's own outgoing capture: without the `saveProjectScenes`
      // below, a throw skips both persists and the scene captured at the top
      // of this function — the user's unsaved work in the OUTGOING scene — is
      // silently lost, and `SceneBrowser.tsx` awaits this with a bare `void`,
      // so the exception would otherwise become an unhandled rejection too.
      // Persisting that capture is safe even with the lockout set: it writes
      // the already-captured outgoing data, not a fresh export of the wrecked
      // engine scene.
      console.error('[Scenes] Switch scene threw after the outgoing scene was captured; persisting that capture:', error);
      saveProjectScenes(project, get().projectId);
      showError(sceneDispatchFailureMessage('The scene could not be opened', error));
      return;
    }
    if (!accepted) {
      // Retain the outgoing capture without relabelling the unchanged engine
      // scene as the rejected target. `rejectionStrandsEditor: false` above is
      // what makes this safe: the outgoing scene is still on screen and still
      // this project's, so its saves must stay enabled — a rejected TARGET is a
      // failed navigation, not a corrupted editor (#10056). Surface it as a
      // toast (the Scene Browser has no other channel) rather than the save-
      // locking banner `sceneLoadError` would raise.
      // Name the cause: no `sceneLoadError` is set here, so the recorded
      // refusal is the only place the engine's reason survives. The
      // `newScene()` fallback keeps the ordinary toast the toolbar's New Scene
      // uses for the same refusal.
      saveProjectScenes(project, get().projectId);
      const lead = 'The scene could not be opened, so the switch was cancelled.';
      const tail = 'You are still on the current scene, which is unchanged.';
      if (result.sceneToLoad) {
        const refusal = get().sceneLoadRefusal();
        showSceneLoadRefusal(`${lead} ${describeSceneLoadRefusal(refusal)} ${tail}`, refusal);
      } else {
        showError(`${lead} ${describeNewSceneRefusal(get().newSceneRefusal())} ${tail}`);
      }
      return;
    }
    saveProjectScenes(result.project, get().projectId);
    get().setScenes(toSceneList(result.project), result.project.activeSceneId);
  },
  storeOpenScene: async () => {
    if (!dispatchCommand) return null;
    const { projectId, sceneLoadError } = get();
    // The engine does not hold this project's scene then (#10056).
    if (sceneLoadError) return `${sceneLoadError.reason} Reload the page, then try again.`;
    const captured = await capturePrefabAwareScene();
    if (get().projectId !== projectId) return 'Another project was opened meanwhile.';
    // In a browser there is an engine by now, so this means that it refused. Its scene is still there to lose.
    if (captured.status === 'unavailable' && typeof window !== 'undefined') return OPEN_SCENE_NOT_STORED;
    try {
      if (captured.status === 'failed') throw new Error(captured.reason);
      const list = openSceneList(projectId);
      const project = list && withCapturedScene(list, captured);
      if (project && changeSceneList(() => saveProjectScenes(project, projectId))) return null;
    } catch (error) {
      console.error('[Scenes] The open scene could not be stored:', error);
    }
    return OPEN_SCENE_NOT_STORED;
  },
  createNewScene: (name) => {
    if (!dispatchCommand) return;
    // The live type travels into the new scene (#10227): a scene created in a
    // 2D project states `metadata.projectType: '2d'`, so switching to it keeps
    // the 2D camera and a cold open comes up 2D. Without the key the engine
    // would still leave the session's type alone on a switch, but a fresh
    // engine would open it 3D.
    const list = openSceneList(get().projectId);
    if (!list) return;
    const { project } = createSceneIn(list, name ?? 'New Scene', get().projectType);
    if (!changeSceneList(() => saveProjectScenes(project, get().projectId))) return;
    get().setScenes(toSceneList(project), project.activeSceneId);
  },
  deleteScene: (sceneId) => {
    if (!dispatchCommand) return;
    const list = openSceneList(get().projectId);
    if (!list) return;
    const result = deleteSceneIn(list, sceneId);
    if (result.error) return;
    if (!changeSceneList(() => saveProjectScenes(result.project, get().projectId))) return;
    get().setScenes(toSceneList(result.project), result.project.activeSceneId);
    const lost = describeScreensWithoutScene(sceneId, result.project.scenes);
    if (lost) showPersistentInfo(lost, { id: 'screens-without-scene' });
  },
  setStartScene: (sceneId) => {
    const list = openSceneList(get().projectId);
    if (!list) return;
    const project = setStartSceneIn(list, sceneId);
    if (!project.scenes.some(({ id }) => id === sceneId)) return;
    if (!changeSceneList(() => saveProjectScenes(project, get().projectId))) return;
    get().setScenes(toSceneList(project), project.activeSceneId);
  },
  duplicateScene: async (sceneId) => {
    if (!dispatchCommand) return;
    // Same refusal as `switchScene` — see its comment (#10056).
    const duplicateLoadError = get().sceneLoadError;
    if (duplicateLoadError) {
      console.error(`[Scenes] Refusing to duplicate: ${duplicateLoadError.reason}`);
      return;
    }
    const captured = await capturePrefabAwareScene();
    if (!dispatchCommand) return;
    const list = openSceneList(get().projectId);
    if (!list) return;
    const project = withCapturedScene(list, captured);
    if (!project) {
      console.error(
        `[Scenes] Refusing to duplicate: ${captured.status === 'failed' ? captured.reason : ''} ` +
          'The copy would be made from stale scene data.'
      );
      return;
    }
    const result = duplicateSceneIn(project, sceneId);
    if ('error' in result) return;
    // First without the screens, so that they stay as they are when there is no room for the copy.
    if (!changeSceneList(() => saveProjectScenes(result.project, get().projectId))) return;
    saveProjectScenes(showScreensInCopy(result.project, sceneId, result.newSceneId), get().projectId);
    get().setScenes(toSceneList(result.project), result.project.activeSceneId);
  },
  // Recovery checkpoints (scene.FR-3.OP-02). The chat handlers
  // (`create_checkpoint` / `restore_checkpoint` / `list_checkpoints` /
  // `delete_checkpoint`) drive the same sceneManager functions, so manual and
  // AI paths persist identical state.
  createCheckpoint: async (label) => {
    if (get().checkpointBusy) return null;
    // A checkpoint of a scene the engine never accepted would record an empty
    // scene as this project's recoverable state — the opposite of a safety net
    // (#10056). Surfaced through the existing `checkpointError` channel.
    const loadError = get().sceneLoadError;
    if (loadError) {
      set({ checkpointError: `${loadError.reason} No checkpoint was saved.` });
      return null;
    }
    const { projectId, projectRevision, sceneOperationRevision, activeSceneId } = get();
    const isCurrent = () => get().projectId === projectId && get().projectRevision === projectRevision && get().sceneOperationRevision === sceneOperationRevision && get().activeSceneId === activeSceneId;
    set({ checkpointBusy: true, checkpointError: null });
    try {
      const edits = commitEditsBeforeCapture();
      if (edits) await edits;
      // Fold the live prefab registry into the captured scene so the checkpoint
      // records the linked instances/definitions the engine export omits
      // (scene.FR-1 N1) — otherwise restoring silently discards them. The
      // completion mode (#9998) is omitted by the engine for the same reason and
      // this read-back skips the SCENE_EXPORTED fold, so it is added here too.
      // So are the game UI (#10557) and the dialogue (#10562).
      const captured = withDialogue(withGameUi(withCompletionMode(
        withCheckpointPrefabData(await captureCheckpointScene(requestSceneExport)),
        get().sceneGraph.completionMode,
      ), useUIBuilderStore.getState().serialize()), useDialogueStore.getState().dialogueTrees);
      if (!isCurrent()) throw new Error('The project or scene changed while capturing. Try again in the intended scene.');
      const project = saveCurrentSceneData(loadProjectScenes(projectId), captured);
      // A checkpoint is independent of the active save. Failure must not alter
      // that save, and all scenes validate before any quota eviction occurs.
      return createCheckpointIn(project, label, projectId).checkpoint;
    } catch (error) {
      set({ checkpointError: (error instanceof Error || error instanceof DOMException) ? error.message : 'The checkpoint could not be saved. Try again.' });
      return null;
    } finally {
      set({ checkpointBusy: false });
    }
  },
  listCheckpoints: () => listCheckpointsIn(get().projectId),
  restoreCheckpoint: async (checkpointId, projectSet = 'both') => {
    if (get().checkpointBusy) return false;
    const before = get();
    const { projectId, projectRevision, activeSceneId } = before;
    // A lockout standing when this restore begins is the lockout the `prior`
    // capture (taken below, before any dispatch) is made under. If it was
    // raised by a THROWN dispatch, that capture is of a possibly-wrecked
    // viewport, so the recovery branch must NOT clear the lockout when it
    // re-applies `prior` — confirming SCENE_LOADED for the wreckage does not
    // make it trustworthy (#10079, finding 4).
    const priorCapturedUnderThrowLockout = isEngineLoadThrewLockout(before.sceneLoadError);
    let sceneOperationRevision = before.sceneOperationRevision;
    const isCurrent = () => get().projectId === projectId && get().projectRevision === projectRevision && get().sceneOperationRevision === sceneOperationRevision && get().activeSceneId === activeSceneId;
    set({ checkpointBusy: true, checkpointError: null, autoSaveEnabled: false });
    let prior: Awaited<ReturnType<typeof captureCheckpointScene>> | undefined;
    let attempted = false;
    // The checkpoint's linked prefab registry is installed eagerly (like
    // `loadScene`), so it must be rolled back if the restore does not complete.
    let prefabSnapshot: PrefabRestoreSnapshot | null = null;
    // So must the project's menus, HUDs and dialogue, with what can be undone.
    let putBackSet: (() => void) | null = null;
    // EVERY scene dispatch this restore makes goes through here, so
    // `sceneLoadError` keeps describing what the ENGINE is actually holding —
    // the same accepted/rejected contract `loadScene` maintains, applied to the
    // one scene-load path that does not go through it. Without the clear, an
    // ACCEPTED restore leaves an earlier rejection standing forever and the
    // correctly restored scene is permanently unsavable: `saveScene`,
    // `saveToCloud`, `EditorLayout`'s autosave ticker, `exportGame`,
    // `switchScene`, `duplicateScene`, `createCheckpoint` and the chat
    // export/switch/duplicate handlers all refuse while it is set, and
    // `SceneLoadErrorNotice` keeps saying saving is off (#10056). Without the
    // set, a REFUSED restore (including the recovery load of the outgoing
    // scene) would leave saving enabled over a viewport the engine never
    // adopted. A missing dispatcher cannot reach this: `captureCheckpointScene`
    // above already fails the restore when there is no engine to ask.
    // Rejection is set here immediately: it is certain the instant the engine
    // answers, exactly like `loadScene`'s own rejection branch. Clearing on
    // ACCEPTANCE is deliberately NOT done here (Sentry) — `dispatchSceneLoad`
    // only reports that the dispatch was not immediately refused, not that
    // `SCENE_LOADED` has confirmed the engine actually applied it. Callers
    // clear `sceneLoadError` themselves once `applyCheckpointScene`'s await
    // resolves, so an accepted-but-still-applying restore does not open a
    // window where a manual save could pass the `sceneLoadError` gate against
    // a viewport that has not yet caught up.
    const dispatchRestoreLoad = (json: string): boolean => {
      let outcome: SceneLoadOutcome;
      try {
        outcome = dispatchSceneLoad(json);
      } catch (error) {
        // Only the ENGINE throwing is a wrecked viewport; see `loadScene`'s
        // catch for why the narrowing matters (#10202 review).
        if (error instanceof EngineDispatchThrewError) {
          set({ sceneLoadError: { reason: `${ENGINE_LOAD_THREW} ${error.message}`, at: Date.now() } });
        }
        throw error;
      }
      if (!outcome.accepted && !isEngineLoadThrewLockout(get().sceneLoadError)) {
        // Keep an existing throw lockout across failed retries: a later
        // recovery must still know that its prior capture is untrusted.
        set({ sceneLoadError: { reason: engineLoadRejectionReason(outcome.error), at: Date.now() } });
      }
      if (outcome.accepted) sceneAccepted();
      return outcome.accepted;
    };
    // `dispatchRestoreLoad`, plus the arrangement sync `loadScene`/`newScene`/
    // `loadTemplate` get. Used ONLY for the primary restore below, never for
    // this function's own rollback (restoring `prior` on failure): `prior` is
    // the scene that was already active — and whose arrangement is still
    // correctly sitting in the store, untouched — before the restore attempt
    // began, so re-syncing there would read "this scene has none" and wipe out
    // the very arrangement the rollback is putting the user back onto. A
    // checkpoint never captures the arrangement either way (#10058).
    const dispatchRestoreLoadAndSyncEditorData = (json: string, commitSet: () => void): boolean => {
      const accepted = dispatchRestoreLoad(json);
      if (accepted) {
        syncEditorDataFromLoadedScene(json, set);
        putBackSet = keepProjectSet();
        commitSet();
        noteReplaced(get, set);
      }
      return accepted;
    };
    try {
      const result = restoreCheckpointIn(checkpointId, projectId);
      if ('error' in result) throw new Error(result.error);
      // A valid restore supersedes earlier template imports and pending setup.
      sceneOperationRevision += 1;
      set({ sceneOperationRevision });
      // Preserve the live, possibly unsaved scene before sending any load —
      // with its completion mode (#9998), which the engine read-back lacks, so
      // a recovery re-apply of `prior` restages that mode rather than the
      // legacy default.
      const edits = commitEditsBeforeCapture();
      if (edits) await edits;
      prior = withCompletionMode(await captureCheckpointScene(requestSceneExport), get().sceneGraph.completionMode);
      if (!isCurrent()) throw new Error('The project changed while restoring. Try again in the intended project.');
      const plan = planCheckpointSet(result.project, projectSet);
      const { project } = plan;
      const active = project.scenes.find((scene) => scene.id === project.activeSceneId)!;
      const activeData = active.data ?? emptySceneFile(active.name);
      // Install the checkpoint's linked prefab registry (and merge its embedded
      // definitions) BEFORE the load, exactly as `loadScene` does — the engine
      // scene carries none of this, so without it the OUTGOING scene's registry
      // stays installed over the restored checkpoint and the next save folds
      // those foreign instances onto it (scene.FR-1 N1 / #10056). The `prefabSnapshot`
      // is this caller's rollback handle, mirroring `loadScene`'s
      // `restorePrefabInstances`/`rollbackPrefabState` pairing.
      prefabSnapshot = restorePrefabInstances(JSON.stringify(activeData));
      if (!prefabSnapshot) {
        throw new Error("The checkpoint's prefab data is invalid or its prefab references form a cycle. The checkpoint was not restored.");
      }
      await applyCheckpointScene(activeData, (json) => {
        attempted = true;
        const accepted = dispatchRestoreLoadAndSyncEditorData(json, plan.commit);
        attempted = accepted;
        return accepted;
      }, requestSceneExport, isCurrent);
      if (!isCurrent()) throw new Error('The project changed while restoring.');
      // `applyCheckpointScene` above only resolves once SCENE_LOADED confirms
      // the engine actually applied this scene — only now is the viewport
      // trustworthy enough to clear the save lockout (Sentry).
      saveProjectScenes(withOffersOf(project, projectId), projectId);
      get().setScenes(toSceneList(project), project.activeSceneId);
      set({ sceneModified: false, sceneLoadError: null });
      lastSetOutcome = plan.outcome;
      return true;
    } catch (error) {
      let message = (error instanceof Error || error instanceof DOMException) ? error.message : 'The checkpoint could not be restored.';
      // The registry was installed eagerly. If the restore did not complete,
      // put the OUTGOING scene's registry AND library back before recovering
      // its scene — otherwise the prefab store would keep the checkpoint's
      // instances over a viewport that is being rolled back to the prior scene
      // (scene.FR-1 N1). No-op when nothing was installed yet.
      if (prefabSnapshot) rollbackPrefabState(prefabSnapshot);
      if (attempted && prior && isCurrent()) {
        try {
          // Plain `dispatchRestoreLoad`, deliberately not the arrangement-
          // syncing variant: `prior` is the scene that was ALREADY active (and
          // whose arrangement is still sitting in the store, untouched) before
          // this restore attempt began, so re-syncing here would incorrectly
          // clear it — a checkpoint capture never carries an arrangement, so
          // the sync would read as "this scene has none" and wipe out the very
          // arrangement the rollback is putting the user back onto (#10058).
          // The per-entity data is different: the restore replaced it, and `prior` has it.
          // So are the menus, HUDs and dialogue, which the restore can have changed.
          // After the dispatch, which empties the scripts of the scene that it replaces.
          (putBackSet as (() => void) | null)?.();
          await applyCheckpointScene(prior, (json) => {
            const accepted = dispatchRestoreLoad(json);
            setOpenedScene(set, prior);
            return accepted;
          }, requestSceneExport, isCurrent);
          // Confirmed by the same SCENE_LOADED wait as the success path above —
          // the prior scene is back, so its name/dirty flag come back with it.
          // The save lockout comes off too UNLESS `prior` was captured under a
          // THREW lockout: re-applying a capture of a viewport a throw may have
          // wrecked, and confirming SCENE_LOADED for it, does not make it
          // trustworthy, so saving stays locked until the user reloads (#10079).
          set({
            sceneName: before.sceneName,
            sceneModified: before.sceneModified,
            sceneLoadError: priorCapturedUnderThrowLockout ? before.sceneLoadError : null,
          });
        } catch {
          message += ' The previous save is intact, but the viewport could not be recovered. Reload the project before editing.';
        }
      }
      // Dispatch rejection restores its own staging. Accepted loads can still
      // complete after timeout, so recovery must not clear their audio here.
      set({ checkpointError: message });
      return false;
    } finally {
      set({ checkpointBusy: false, autoSaveEnabled: before.autoSaveEnabled });
    }
  },
  deleteCheckpoint: (checkpointId) => {
    if (get().checkpointBusy) return listCheckpointsIn(get().projectId);
    set({ checkpointError: null });
    try {
      return deleteCheckpointIn(checkpointId, get().projectId);
    } catch (error) {
      set({ checkpointError: (error instanceof Error || error instanceof DOMException) ? error.message : 'The checkpoint could not be deleted. Try again.' });
      return listCheckpointsIn(get().projectId);
    }
  },
});
