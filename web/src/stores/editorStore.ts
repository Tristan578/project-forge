import { notifyCaptureWorkloadChange, observeCaptureCommand } from '@/lib/perf/captureStability';
/**
 * Zustand store for editor state management.
 *
 * This store is composed of domain slices for better maintainability.
 * All original exports are preserved for backward compatibility.
 */

import { create } from 'zustand';
import { trackCommandDispatched } from '@/lib/analytics/events';
import { addBreadcrumb, captureException } from '@/lib/monitoring/sentry-client';
import { CLOSED_GENERATION_PROJECT } from '@/lib/scenes/generationProjectConfirmation';
import { newRequestId } from '@/lib/engine/requestId';
import { checkCommandBatch, checkCommandPayload } from '@/lib/engine/commandPayloadGuard';
import { showError, showInfo } from '@/lib/toast';
import { dropScriptDrafts, useScriptDraftStore } from './scriptDraftStore';
// Namespace import so partial test mocks of `@/hooks/useEngine` (which omit
// the snapshot setter) don't throw at module load. We feature-detect the
// export at runtime instead of relying on the named binding being present.
import * as engineModule from '@/hooks/useEngine';
import type { BatchResult, CommandResponse } from '@/hooks/useEngine';

// Import all slices
import {
  SelectionSlice,
  createSelectionSlice,
  setSelectionDispatcher,
  SceneGraphSlice,
  createSceneGraphSlice,
  setSceneGraphDispatcher,
  TransformSlice,
  createTransformSlice,
  setTransformDispatcher,
  MaterialSlice,
  createMaterialSlice,
  setMaterialDispatcher,
  LightingSlice,
  createLightingSlice,
  setLightingDispatcher,
  PhysicsSlice,
  createPhysicsSlice,
  setPhysicsDispatcher,
  AudioSlice,
  createAudioSlice,
  setAudioDispatcher,
  AnimationSlice,
  createAnimationSlice,
  setAnimationDispatcher,
  ParticleSlice,
  createParticleSlice,
  setParticleDispatcher,
  ScriptSlice,
  createScriptSlice,
  setScriptDispatcher,
  GameSlice,
  createGameSlice,
  setGameDispatcher,
  setWinnabilityStateReader,
  SpriteSlice,
  createSpriteSlice,
  setSpriteDispatcher,
  HistorySlice,
  createHistorySlice,
  setHistoryDispatcher,
  SceneSlice,
  createSceneSlice,
  setSceneDispatcher,
  hasDeferredSceneLoad,
  AssetSlice,
  createAssetSlice,
  setAssetDispatcher,
  EditModeSlice,
  createEditModeSlice,
  setEditModeDispatcher,
  BridgeSlice,
  createBridgeSlice,
  SceneLightSlice,
  createSceneLightSlice,
  LocalizationSlice,
  createLocalizationSlice,
  OrchestratorSlice,
  createOrchestratorSlice,
} from './slices';

// Re-export all types for backward compatibility
export * from './slices/types';

// Combined editor state type
export type EditorState =
  & SelectionSlice
  & SceneGraphSlice
  & TransformSlice
  & MaterialSlice
  & LightingSlice
  & PhysicsSlice
  & AudioSlice
  & AnimationSlice
  & ParticleSlice
  & ScriptSlice
  & GameSlice
  & SpriteSlice
  & HistorySlice
  & SceneSlice
  & AssetSlice
  & EditModeSlice
  & BridgeSlice
  & SceneLightSlice
  & LocalizationSlice
  & OrchestratorSlice;

// Create the store by composing all slices
export const useEditorStore = create<EditorState>()((...args) => ({
  ...createSelectionSlice(...args),
  ...createSceneGraphSlice(...args),
  ...createTransformSlice(...args),
  ...createMaterialSlice(...args),
  ...createLightingSlice(...args),
  ...createPhysicsSlice(...args),
  ...createAudioSlice(...args),
  ...createAnimationSlice(...args),
  ...createParticleSlice(...args),
  ...createScriptSlice(...args),
  ...createGameSlice(...args),
  ...createSpriteSlice(...args),
  ...createHistorySlice(...args),
  ...createSceneSlice(...args),
  ...createAssetSlice(...args),
  ...createEditModeSlice(...args),
  ...createBridgeSlice(...args),
  ...createSceneLightSlice(...args),
  ...createLocalizationSlice(...args),
  ...createOrchestratorSlice(...args),
}));



// Scene/project transitions can begin before the engine publishes its new graph.
// Subscribe once, synchronously, so captures need no lazy-store-import window.
useEditorStore.subscribe((state, previous) => {
  if (state.projectId !== previous.projectId ||
      state.projectRevision !== previous.projectRevision ||
      state.sceneOperationRevision !== previous.sceneOperationRevision ||
      state.activeSceneId !== previous.activeSceneId ||
      state.engineMode !== previous.engineMode) {
    notifyCaptureWorkloadChange();
  }
});

// E2E store exposure (__EDITOR_STORE, __CHAT_STORE, __FORGE_DISPATCH) is done
// in a SINGLE place — EditorLayout's post-hydration useEffect — so all three
// globals appear atomically. A module-level fallback here would set only
// __EDITOR_STORE before hydration, letting waitForEditorStore() return while
// __CHAT_STORE is still absent and racing the strict-mode readStore() calls.

// Register a synchronous snapshot of editor state with the WASM panic
// interceptor. The interceptor runs on the panicking caller's stack frame
// (inside `console.error`), so the provider must be sync — async lookups
// would race the crash. The provider is best-effort: if any field is missing
// or throws, the interceptor falls back to an empty snapshot.
//
// Wrapped in try/catch so partial test mocks of `@/hooks/useEngine` that omit
// the setter (vitest 4 raises on missing-export access via a Proxy) don't
// crash module evaluation. In production all exports are present.
try {
  const setter = engineModule.setEngineSnapshotProvider;
  if (typeof setter === 'function') {
    setter(() => {
      const state = useEditorStore.getState();
      const sceneNodes = state.sceneGraph?.nodes;
      return {
        entityCount: sceneNodes ? Object.keys(sceneNodes).length : 0,
        selectionSize: state.selectedIds?.size ?? 0,
        primarySelection: state.primaryId ?? null,
        canUndo: state.canUndo,
        canRedo: state.canRedo,
        undoDescription: state.undoDescription,
        engineMode: state.engineMode,
        recentCommands: _recentCommands.slice(),
      };
    });
  }
} catch {
  /* useEngine mocked without snapshot setter — diagnostics off in this test only */
}

// Ring buffer of the most recent engine commands. Surfaced in WASM panic
// reports so a crash includes the trail of commands that led to it.
const COMMAND_RING_SIZE = 20;
const _recentCommands: string[] = [];

function recordCommand(command: string): void {
  _recentCommands.push(command);
  if (_recentCommands.length > COMMAND_RING_SIZE) {
    _recentCommands.shift();
  }
  addBreadcrumb({
    category: 'engine.command',
    message: command,
    level: 'info',
  });
}

/** Last N engine commands dispatched (oldest first). For crash diagnostics. */
export function getRecentCommands(): readonly string[] {
  return _recentCommands;
}

// Commands whose rejection has already been reported to Sentry this session.
// A rejection inside a per-frame dispatch would otherwise flood the issue
// stream; the console signal below stays unthrottled.
const _reportedRejections = new Set<string>();

const REJECTED_ACTION_LABELS: Readonly<Record<string, string>> = {
  batch: 'apply those changes',
  export_scene: 'save the scene',
  load_scene: 'load the scene',
  new_scene: 'create a new scene',
  save_scene: 'save the scene',
  spawn_entity: 'add the entity',
  delete_entity: 'delete the entity',
  // A format refusal (`<command> refused: …`) is shown with its reason by
  // assetSlice as well; this generic line covers every other rejection.
  import_gltf: 'import the model',
  load_texture: 'load the texture',
};

/**
 * The user-facing sentence for a command that did not go through.
 *
 * `threw` is the dispatcher reporting a CAUGHT throw from the engine call,
 * not a refusal: the engine may already have acted, and for a scene command
 * the store then shows "due to an engine error … reload" (#10202). Saying
 * "rejected the change" right before that toast would contradict it, so the
 * wording branches here while the console line and the Sentry report below
 * carry the raw engine text unchanged either way (#10202 review, m4).
 */
function rejectedActionMessage(command: string, threw: boolean): string {
  const action = REJECTED_ACTION_LABELS[command] ?? 'complete that action';
  return threw
    ? `Couldn't ${action}. The engine ran into an error.`
    : `Couldn't ${action}. The engine rejected the change.`;
}

/**
 * Surface an engine rejection that no caller can observe.
 *
 * The engine answers every command with a `CommandResponse` and rejects a
 * number of them by design, but ~40 single-dispatch call sites ignore the
 * return value — the failure was invisible until someone noticed the effect
 * never happened (PF-1097 lived that way for its whole life). Reporting here,
 * in the wrapper every dispatch already passes through, covers all of them
 * without touching a single caller.
 *
 * Monitoring must never break dispatch, so every step is guarded.
 * @param threw Whether the answer was a caught throw (`CommandResponse.threw`)
 *   rather than a refusal; only the notification wording reads it.
 * @param notify Whether to show the generic toast at all. `false` when a
 *   caller that CAN observe the answer is about to report it itself — see
 *   {@link reportsItsOwnThrow}; the console line and the Sentry report are
 *   unconditional.
 */
function reportCommandRejected(
  command: string,
  error: string | undefined,
  { threw = false, notify = true }: { threw?: boolean; notify?: boolean } = {},
): void {
  // A refusal is the person's input being turned away, not an engine fault.
  // This applies to ANY command that answers with its own `<command> refused: `
  // prefix, present and future; the generic toast and the Sentry exception
  // are for faults, so neither fires here, only a breadcrumb for the session
  // trail. The contract that comes with the prefix: the CALLER must surface
  // the refusal itself, because nothing else will. Today assetSlice does so
  // for `load_texture` and `import_gltf` (the file and the reason, on every
  // refused file - #10396); a command that adopts the prefix without a caller
  // showing it would be refused silently.
  if (error?.startsWith(`${command} refused: `)) {
    try {
      addBreadcrumb({ category: 'engine.command.refused', message: `${command}: ${error}`, level: 'info' });
    } catch {
      /* monitoring is best-effort */
    }
    return;
  }
  const engineError = error ?? 'no error message';
  console.error(`Engine rejected command '${command}': ${engineError}`);

  const firstRejection = !_reportedRejections.has(command);
  if (firstRejection) {
    _reportedRejections.add(command);
    if (notify) {
      try {
        // Product wording only: neither the internal command vocabulary nor
        // the raw engine error belongs in a user-visible notification.
        showError(rejectedActionMessage(command, threw));
      } catch {
        /* notifications are best-effort — never let them break dispatch */
      }
    }
  }

  try {
    addBreadcrumb({
      category: 'engine.command.rejected',
      message: `${command}: ${engineError}`,
      level: 'error',
    });
    if (firstRejection) {
      captureException(new Error(`Engine rejected command '${command}'`), {
        command,
        engineError,
      });
    }
  } catch {
    /* monitoring is best-effort — never let it throw into the dispatch path */
  }
}

/**
 * The commands that replace the whole scene. The engine answers each one as
 * soon as it has QUEUED it, applies it on its next frame, and only then emits
 * SCENE_LOADED (`apply_scene_load` / `apply_new_scene` in
 * `engine/src/bridge/scene_io.rs`). Nothing else queues a scene replacement.
 */
const SCENE_REPLACING_COMMANDS: ReadonlySet<string> = new Set(['load_scene', 'new_scene']);

/**
 * Does the caller of this answer report it to the user itself, so the generic
 * toast would be a second notice for one event?
 *
 * Only for a scene-replacing command whose engine call THREW. Those two
 * commands are dispatched from exactly one place, `sceneSlice`'s
 * `dispatchSceneCommand`, which re-raises a `threw` answer as
 * `EngineDispatchThrewError` — so the slice sets the `ENGINE_LOAD_THREW` save
 * lockout (`SceneLoadErrorNotice` shows it) and the caller's `catch` shows the
 * one reload sentence (`ENGINE_THREW_RELOAD_GUIDANCE`). Toasting "Couldn't
 * load the scene. The engine ran into an error." here as well put two
 * notices on screen for one failure (#10202 review, round 2); the console
 * line and the Sentry report still fire from here, because they are the
 * record and the slice keeps none.
 *
 * A clean REFUSAL of the same commands keeps the generic toast: the slice
 * returns `false` for it, and most of its callers (a cold open, a deferred
 * replay) surface nothing of their own. Any other command keeps it for every
 * answer, since nothing downstream can observe the response.
 */
function reportsItsOwnThrow(command: string, threw: boolean): boolean {
  return threw && SCENE_REPLACING_COMMANDS.has(command);
}

/**
 * Drop every game-component adjustment marker (PF-1148) once the engine has
 * agreed to replace the scene.
 *
 * A marker says "this field holds X because you asked for Y", keyed by entity
 * id. The outgoing scene's markers describe requests made of entities that are
 * about to be despawned, and nothing else removes them: `GAME_COMPONENT_CHANGED`
 * prunes only a marker whose field now holds a DIFFERENT value. Reloading the
 * same scene file, restoring a checkpoint or loading a template with fixed ids
 * brings the same id back holding the applied value, and the marker would then
 * report a request nobody made of the scene on screen.
 *
 * Here, when the engine accepts the command, and NOT in the SCENE_LOADED
 * handler. The scene is applied a frame later, and a caller can already have
 * written the INCOMING scene's components by then: `create_scene_from_description`
 * calls `newScene()` and adds its components in the same task. Clearing on
 * SCENE_LOADED would erase exactly those markers, and they are true.
 */
function forgetOutgoingSceneAdjustments(): void {
  if (Object.keys(useEditorStore.getState().gameComponentAdjustments).length === 0) return;
  useEditorStore.setState({ gameComponentAdjustments: {} });
}

/**
 * Drop the scripts and the script drafts of the scene that is being replaced (#10643).
 *
 * Both are kept by entity id, and a copy of a scene has the same ids: a draft that
 * outlived its scene was saved into the copy. At the same moment as the markers above,
 * and for the same reason: a caller may write the incoming scene's scripts right after.
 */
function forgetOutgoingSceneScripts(): void {
  // The drafts first: a script that goes with its scene was not changed by someone else.
  const lost = [...useScriptDraftStore.getState().drafts.keys()];
  dropScriptDrafts(lost);
  if (lost.length > 0) showInfo('Another scene is open. Script changes that you had not saved in the last one are gone.');
  const { allScripts, primaryScript } = useEditorStore.getState();
  if (primaryScript || Object.keys(allScripts).length > 0) useEditorStore.setState({ allScripts: {}, primaryScript: null });
}

/**
 * Did the engine itself, or a guard in front of it, refuse the command?
 *
 * An explicit `success: false`, and not one the dispatcher built from a
 * CAUGHT throw (`threw`). Those have the same `success` and opposite meanings
 * for a scene replacement: a refusal left the scene on screen, while a throw
 * may have arrived after the engine had already queued the new one.
 */
function isEngineRefusal(response: CommandResponse | void): boolean {
  return !!response && response.success === false && response.threw !== true;
}

/**
 * Tell the engine when the editor that asks for the scene shows Edit mode. The
 * author then sees and changes the live scene, so that is what must come back, even
 * if the engine still plays (#10615). Here, so that no caller can forget it.
 */
function withEditorMode(command: string, payload: unknown): unknown {
  if (command !== 'export_scene' || useEditorStore.getState().engineMode !== 'edit') return payload;
  return { ...(payload as object | null | undefined), editing: true };
}

// Command dispatcher type - will be set by useEngine hook.
// The return value is what makes an engine rejection observable; callers that
// do not care may still ignore it (a value-returning function is assignable to
// a `=> void` parameter), which is why widening this needed no call-site churn.
type CommandDispatcher = (command: string, payload: unknown) => CommandResponse | void;
let _dispatchCommand: CommandDispatcher | null = null;
let onDispatcherRevoked: (() => void) | undefined;

/** Install a command owner and return a release function for that owner only. */
export function setCommandDispatcher(dispatcher: CommandDispatcher, onRevoked?: () => void): () => void {
  // Close the previous attachment before installing any new slices or replaying
  // a deferred load. Do not detach the scene slice here: a valid deferred load
  // belongs to the project opening this attachment and must survive to replay.
  onDispatcherRevoked?.();
  _dispatchCommand = null;
  _dispatchCommandBatch = null;
  onDispatcherRevoked = onRevoked;
  invalidateGenerationProjectConfirmation();
  // Wrap dispatcher to emit Vercel analytics + Sentry breadcrumb for every
  // engine command. Tracking is fire-and-forget and never blocks dispatch.
  const tracked: CommandDispatcher = (command, payload) => {
    if (_dispatchCommand !== tracked) return { success: false, error: 'Engine attachment is no longer active' };
    const project = useEditorStore.getState();
    if (command === 'export_scene' && project.generationRecoverySaveRevision === project.projectRevision) {
      return { success: false, error: 'Wait for the recovered project scene before saving' };
    }
    const sceneReplacement = SCENE_REPLACING_COMMANDS.has(command) || command === 'import_scene_json';
    if (command === 'load_scene' || command === 'new_scene') {
      // A new scene starts a new user session for rejection notifications.
      _reportedRejections.clear();
    }
    trackCommandDispatched(command);
    recordCommand(command);
    // Bounded here rather than only in the engine. The Rust guard cannot see a
    // payload until `serde_wasm_bindgen` has already walked it recursively to
    // build the value it checks, and on wasm32 overflowing that walk is an
    // unrecoverable trap that kills the engine instance. This is the last point
    // at which the structure is still a JS object.
    const tooBig = checkCommandPayload(command, payload);
    if (tooBig) {
      reportCommandRejected(command, tooBig);
      return { success: false, error: tooBig };
    }
    // Close before dispatch, so a subscriber cannot import against an outgoing
    // graph while a replacement is being accepted. The engine queues these
    // commands and echoes the id asynchronously from its actual load event.
    const before = useEditorStore.getState();
    const requestId = sceneReplacement && before.projectId !== null ? newRequestId() : null;
    if (sceneReplacement) useEditorStore.setState(CLOSED_GENERATION_PROJECT);
    if (_dispatchCommand !== tracked) return { success: false, error: 'Engine attachment is no longer active' };
    let response: CommandResponse | void = undefined;
    try {
      const correlated = requestId === null ? payload : { ...(payload as object | null | undefined), requestId };
      response = dispatcher(command, withEditorMode(command, correlated));
      if (requestId !== null) {
        const current = useEditorStore.getState();
        if (_dispatchCommand === tracked && current.projectRevision === before.projectRevision && current.projectId === before.projectId
            && current.generationEngineAttachRevision === before.generationEngineAttachRevision) {
          if (isEngineRefusal(response)) {
            // A clean non-replacing refusal can keep a previously established
            // confirmation. Never revive an unconfirmed pending request.
            useEditorStore.setState({ confirmedGenerationProjectRevision: before.confirmedGenerationProjectRevision,
              confirmedGenerationSceneRequestId: before.confirmedGenerationSceneRequestId });
          } else if (response?.success !== false) {
            useEditorStore.setState({ pendingGenerationProjectRevision: before.projectRevision,
              pendingGenerationSceneRequestId: requestId });
          }
        }
      }
    } finally {
      // Anything but the engine's own refusal may have replaced the scene, and
      // a marker on a scene that may be gone is the false report this must not
      // leave behind. A throw counts however it arrives: rethrown (`response`
      // is still undefined here), or caught by the dispatcher and answered as
      // `{ success: false, threw: true }`, which is what `useEngineEvents` —
      // the dispatcher the editor registers — does. `handle_command` queues
      // the replacement before it serializes its answer, and the `Err` it
      // returns after dispatching comes from that serialization
      // (`engine/src/bridge/mod.rs`).
      if (_dispatchCommand === tracked && SCENE_REPLACING_COMMANDS.has(command) && !isEngineRefusal(response)) {
        forgetOutgoingSceneAdjustments();
        forgetOutgoingSceneScripts();
      }
    }
    // Only an explicit `success: false` is a rejection. A dispatcher that
    // returns nothing (every test double, and any pre-PF-1098 caller) is not
    // reporting failure, and must not be treated as if it were.
    if (response && response.success === false) {
      const threw = response.threw === true;
      reportCommandRejected(command, response.error, { threw, notify: !reportsItsOwnThrow(command, threw) });
    } else {
      observeCaptureCommand(command);
    }
    return response;
  };
  _dispatchCommand = tracked;

  // Set tracked dispatcher for all slices so every command emits analytics
  setSelectionDispatcher(tracked);
  setSceneGraphDispatcher(tracked);
  setTransformDispatcher(tracked);
  setMaterialDispatcher(tracked);
  setLightingDispatcher(tracked);
  setPhysicsDispatcher(tracked);
  setAudioDispatcher(tracked);
  setAnimationDispatcher(tracked);
  setParticleDispatcher(tracked);
  setScriptDispatcher(tracked);
  setGameDispatcher(tracked);
  // Wire the pre-play winnability gate's cross-slice reader. play() lives in
  // gameSlice but the validator needs the scene graph from another slice.
  setWinnabilityStateReader(() => {
    const state = useEditorStore.getState();
    return { sceneGraph: state.sceneGraph, allGameComponents: state.allGameComponents };
  });
  setSpriteDispatcher(tracked);
  setHistoryDispatcher(tracked);
  setAssetDispatcher(tracked);
  setEditModeDispatcher(tracked);
  // Installing the scene dispatcher may synchronously replay a deferred load.
  // All slices and the new attachment revision must already be installed.
  setSceneDispatcher(tracked, () => {
    if (_dispatchCommand !== tracked) return;
    _dispatchCommand = null;
    _dispatchCommandBatch = null;
    onDispatcherRevoked?.();
    onDispatcherRevoked = undefined;
    invalidateGenerationProjectConfirmation();
  });
  return () => {
    if (_dispatchCommand === tracked) setSceneDispatcher(null);
  };
}

function invalidateGenerationProjectConfirmation(): void {
  useEditorStore.setState(state => ({ ...CLOSED_GENERATION_PROJECT, generationEngineAttachRevision: state.generationEngineAttachRevision + 1 }));
}

// Engine reset is a real detach even when React retains the editor store.
try { engineModule.setEngineResetListener?.(() => {
  const project = useEditorStore.getState();
  if (hasDeferredSceneLoad() && project.projectId !== null) {
    useEditorStore.setState({ generationRecoverySaveRevision: project.projectRevision });
  }
  // Startup recovery is not a page close. The page still owns its held open
  // and cancels on cleanup; the next attachment replays it once.
  setSceneDispatcher(null, undefined, true);
}); } catch { /* Partial test mock. */ }

/** Get the raw command dispatcher for direct engine communication. */
export function getCommandDispatcher(): CommandDispatcher | null {
  return _dispatchCommand;
}

// Batch command dispatcher - set by useEngine hook
type BatchCommandDispatcher = (commands: Array<{ command: string; payload?: unknown }>) => import('@/hooks/useEngine').BatchResult;
let _dispatchCommandBatch: BatchCommandDispatcher | null = null;

export function setCommandBatchDispatcher(dispatcher: BatchCommandDispatcher | undefined): void {
  if (!dispatcher) {
    _dispatchCommandBatch = null;
    return;
  }
  const tracked: BatchCommandDispatcher = (commands) => {
    if (_dispatchCommandBatch !== tracked) return {
      success: false, results: commands.map(() => ({ success: false, error: 'Engine attachment is no longer active' })),
    };
    const project = useEditorStore.getState();
    if (project.generationRecoverySaveRevision === project.projectRevision && commands.some(({ command }) => command === 'export_scene')) {
      return { success: false, results: commands.map(() => ({ success: false, error: 'Wait for the recovered project scene before saving' })) };
    }
    for (const { command } of commands) {
      trackCommandDispatched(command);
      recordCommand(command);
    }
    // The whole envelope, not each payload in turn: the batch crosses into WASM
    // as one value, so it is the envelope that gets walked recursively.
    const tooBig = checkCommandBatch(commands);
    if (tooBig) {
      // One report for one refusal. Reporting per command would emit up to a
      // few hundred console lines for a single event, and — worse — would enter
      // every command in the batch into the session-scoped dedup set, so a
      // later genuine rejection of any of them would never reach Sentry.
      reportCommandRejected('batch', tooBig);
      return {
        success: false,
        // One result per command, in order — callers index into this array.
        results: commands.map(() => ({ success: false, error: tooBig })),
      };
    }
    // A batched/raw replacement has no editor-owned correlated receipt. Do
    // not leave a previously confirmed project open while its graph changes.
    if (commands.some(({ command }) => SCENE_REPLACING_COMMANDS.has(command) || command === 'import_scene_json')) {
      useEditorStore.setState(CLOSED_GENERATION_PROJECT);
    }
    if (_dispatchCommandBatch !== tracked) return {
      success: false, results: commands.map(() => ({ success: false, error: 'Engine attachment is no longer active' })),
    };
    let result: BatchResult | undefined;
    try {
      result = dispatcher(commands.map((item) => ({ ...item, payload: withEditorMode(item.command, item.payload) })));
      commands.forEach(({ command }, index) => {
        // Successful items still invalidate a capture when another batch item fails.
        if (result?.results[index]?.success !== false) observeCaptureCommand(command);
      });
      return result;
    } finally {
      // Item by item, on the item's own answer, EXCEPT when there is no answer
      // to read because the engine call threw. `useEngineEvents` answers both a
      // batch it never sent and a batch whose engine call threw with no
      // results; only `threw` tells them apart, and they are opposite facts.
      // A batch never sent replaced nothing. A thrown one may have replaced
      // the scene: `handle_command_batch` runs every command, queueing any
      // scene replacement, before it serializes the answers, and that
      // serialization is the only `Err` it returns (`engine/src/bridge/mod.rs`).
      // A rethrown throw leaves `result` undefined, and is read the same way.
      const outcomeUnknown = result === undefined || result.threw === true;
      const replaced = commands.some(({ command }, i) => SCENE_REPLACING_COMMANDS.has(command)
        && (outcomeUnknown || result?.results[i]?.success === true));
      if (_dispatchCommandBatch === tracked && replaced) {
        forgetOutgoingSceneAdjustments();
        forgetOutgoingSceneScripts();
      }
    }
  };
  _dispatchCommandBatch = tracked;
}

export function getCommandBatchDispatcher(): BatchCommandDispatcher | null {
  return _dispatchCommandBatch;
}

// Play tick callback for script runner
type PlayTickCallback = (data: unknown) => void;
let _playTickCallback: PlayTickCallback | null = null;

export function setPlayTickCallback(cb: PlayTickCallback | null) {
  _playTickCallback = cb;
}

export function firePlayTick(data: unknown) {
  _playTickCallback?.(data);
}
