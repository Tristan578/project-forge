/**
 * What counts as an edit of the open scene, and the export that follows it (#10628).
 *
 * The engine tells the browser nothing while a scene stays as it is. So every edit marks the
 * scene as unsaved itself, in one of these ways:
 *
 * - a command that the editor sends, unless it is in `NOT_AN_EDIT` (`noteCommand`);
 * - a new entry in the engine's history: gizmos, and the shortcuts of the viewport (`noteSceneEdited`);
 * - a scene graph that differs from the last one: a model that finished loading (`noteSceneGraph`);
 * - `sceneModified` set directly, for what the engine does not know: menus, dialogue, music, the
 *   completion mode, prefabs. `editorStore` subscribes to that flag and calls `scheduleSceneExport`.
 */
import { invalidateSceneCache } from '@/lib/ai/cachedContext';
import { DEBOUNCE_TRANSFORM_AUTOSAVE_MS } from '@/lib/config/timeouts';
import { hasSameNodes } from '@/lib/perf/captureStability';
import { isRecoveryExportNeeded, isRecoverySettling } from '@/lib/storage/autoSave';
import { useEditorStore, type SceneGraph } from '@/stores/editorStore';

/** Commands that leave the saved scene as it is. `get_*`, `list_*` and `query_*` do too. */
const NOT_AN_EDIT: ReadonlySet<string> = new Set([
  // The view and the selection
  'resize', 'select_entity', 'select_entities', 'clear_selection', 'set_gizmo_mode', 'set_coordinate_mode',
  'focus_camera', 'orbit_camera', 'set_camera_preset', 'set_snap_settings', 'toggle_grid',
  'enter_edit_mode', 'exit_edit_mode', 'set_selection_mode', 'select_elements',
  'toggle_debug_physics', 'set_debug_physics2d', 'enable_physics_debug', 'disable_physics_debug',
  // Playing the game, or previewing a part of it
  'play', 'stop', 'pause', 'resume', 'pin_frame_rate', 'unpin_frame_rate', 'mouse_delta', 'camera_shake',
  'play_audio', 'stop_audio', 'pause_audio',
  'play_animation', 'pause_animation', 'resume_animation', 'stop_animation', 'seek_animation',
  'set_animation_speed', 'set_animation_loop', 'set_animation_blend_weight', 'set_clip_speed', 'preview_clip',
  'play_skeletal_animation2d',
  'apply_force', 'apply_impulse', 'apply_force2d', 'apply_force_2d', 'apply_impulse2d', 'apply_impulse_2d',
  'set_linear_velocity', 'set_angular_velocity', 'set_linear_velocity_2d', 'set_angular_velocity_2d',
  'raycast', 'raycast_query', 'raycast2d',
  // Reading, checking and saving
  'export_scene', 'export_scene_json', 'save_scene', 'validate_scene', 'validate_wgsl',
  // The bytes of a file that the scene names already
  'restore_asset',
  // Another scene takes its place, which SCENE_LOADED reports
  'load_scene', 'import_scene_json', 'new_scene',
  // The history says whether there was anything to undo
  'undo', 'redo',
  // Settings of the engine that no scene file has
  'set_performance_budget', 'set_simplification_backend',
]);

/** Whether an accepted command changes the scene. One that nobody has listed counts as an edit. */
export function isSceneEdit(command: string): boolean {
  return !/^(get|list|query)_/.test(command) && !NOT_AN_EDIT.has(command);
}

let timer: ReturnType<typeof setTimeout> | null = null;
/** Until the graph of a scene that was just loaded has arrived, a new graph is not an edit. */
let isLoading = true;
let lastGraph: SceneGraph | null = null;
/** An export was asked for and has not been answered. */
let isExporting = false;
let isEditedSinceRequest = false;
/** Another scene was asked for and has not been reported as loaded. */
let isLoadRequested = false;
let isEditedSinceLoad = false;

/**
 * Export the scene once the author stops editing, which writes the recovery copies.
 * @param restart Whether to begin the wait anew, although a project that was just opened is waiting for its first export.
 */
export function scheduleSceneExport(restart = false): void {
  // While a project settles, keep the first deadline: that export ends it.
  if (timer && !restart && isRecoverySettling()) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    isLoading = false;
    const state = useEditorStore.getState();
    // Never the running game. `resumeSceneExport` asks again after it.
    if (!state.autoSaveEnabled || state.engineMode !== 'edit') return;
    if (state.sceneModified || isRecoveryExportNeeded()) state.saveScene();
  }, DEBOUNCE_TRANSFORM_AUTOSAVE_MS);
}

/** The game has stopped, and an export that was due while it ran was skipped. */
export function resumeSceneExport(): void {
  if (useEditorStore.getState().sceneModified || isRecoveryExportNeeded()) scheduleSceneExport();
}

let isGameCommand = false;
/** Run what a script of the running game asks for through the editor's store. It is no edit of the author. */
export function asGameCommand<T>(run: () => T): T {
  isGameCommand = true;
  try {
    return run();
  } finally {
    isGameCommand = false;
  }
}

/** The scene has an edit that is not saved. */
export function noteSceneEdited(): void {
  isEditedSinceLoad = isLoadRequested;
  useEditorStore.setState({ sceneModified: true });
  scheduleSceneExport();
  invalidateSceneCache();
}

/** The engine accepted a command from the editor. */
export function noteCommand(command: string): void {
  if (isGameCommand || !isSceneEdit(command)) return;
  // What the engine reports itself is in the export that follows: it writes that at the end of the frame.
  isEditedSinceRequest = true;
  noteSceneEdited();
}

/** The engine is about to get a command. It exports and loads a frame later, and other commands can follow at once. */
export function noteRequest(command: string): void {
  if (command === 'export_scene') {
    if (!isExporting) isEditedSinceRequest = false;
    isExporting = true;
  } else if (command === 'load_scene' || command === 'import_scene_json' || command === 'new_scene') {
    isLoadRequested = true;
    isEditedSinceLoad = false;
  }
}

/** @returns Whether the scene was edited after the export that has now arrived was asked for. */
export function endSceneExport(): boolean {
  const isEdited = isExporting && isEditedSinceRequest;
  isExporting = false;
  return isEdited;
}

/**
 * The engine has put a scene in place of the last one. Its graph follows, unless it is the same.
 * @returns Whether the new scene was edited already, right after it was asked for.
 */
export function noteSceneLoaded(): boolean {
  isLoading = true;
  scheduleSceneExport(true);
  const isEdited = isEditedSinceLoad;
  isEditedSinceLoad = false;
  isLoadRequested = false;
  return isEdited;
}

/** The engine sent its scene graph. Play changes it too, and stopping puts everything back. */
export function noteSceneGraph(graph: SceneGraph): void {
  if (useEditorStore.getState().engineMode !== 'edit') return;
  // Not the order of the roots, which is the engine's own and changes without an edit.
  const isSame = lastGraph !== null && hasSameNodes(lastGraph, graph);
  lastGraph = graph;
  if (isLoading) {
    // The scene that the engine starts with is not reported as loaded.
    if (!timer) scheduleSceneExport();
    return;
  }
  if (!isSame) noteSceneEdited();
}
