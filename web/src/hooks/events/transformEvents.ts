import { notifyCaptureWorkloadChange, observeCaptureGraph } from '@/lib/perf/captureStability';
/**
 * Event handlers for transform/scene graph/selection/history/snap/mode.
 */

import { CLOSED_GENERATION_PROJECT } from '@/lib/scenes/generationProjectConfirmation';
import { useEditorStore, type SceneGraph, type TransformData, type SnapSettings, type CameraPreset, type CoordinateMode, type EngineMode } from '@/stores/editorStore';
import { saveAutoSave } from '@/lib/sceneFile';
import { settleReparent } from '@/lib/engine/reparentResults';
import { showError } from '@/lib/toast';
import { boundDisplayName } from '@/lib/text/boundDisplayName';
import { isRecoverySettling, keepRecoveryCopy, recoverySceneLoaded } from '@/lib/storage/autoSave';
import { invalidateSceneCache } from '@/lib/ai/cachedContext';
import { releaseEntityAudio, resetEntityAudioGraphForScene } from '@/lib/audio/entityAudioGraph';
import { takeStagedSceneAudio } from '@/lib/audio/sceneAudioManifest';
import { foldCompletionModeIntoSceneJson } from '@/lib/scenes/sceneCompletionMode';
import { foldDialogueIntoSceneJson } from '@/lib/scenes/sceneDialogue';
import { foldGameUiIntoSceneJson } from '@/lib/scenes/sceneGameUi';
import { foldSceneIdIntoSceneJson } from '@/lib/scenes/sceneSetKeys';
import { foldArrangementIntoSceneJson, useMusicArrangementStore } from '@/lib/music/arrangementStore';
import { useDialogueStore } from '@/stores/dialogueStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import {
  forgetEntities, isGraphOfOpenScene, rememberEntitiesBeforePlay, sceneOpened, takeRemovedEntityIds,
} from '@/lib/scenes/deletedEntities';
import { completionModeAtSceneBoundary } from '@/stores/slices/sceneGraphSlice';
import type { SceneNode } from '@/stores/slices/types';
import { castPayload, type SetFn, type GetFn } from './types';
import { applyWhenPrimary } from './primaryGate';
import { SCENE_EXPORTED_EVENT, type SceneExportedDetail } from '@/lib/engine/sceneExportWire';
import { DEBOUNCE_TRANSFORM_AUTOSAVE_MS } from '@/lib/config/timeouts';
import { recordEntityObservation } from '@/lib/game-creation/engineObservation';
import { foldExportedSceneJson } from '@/lib/prefabs/prefabSceneFold';
import { CHECKPOINT_EXPORT_PREFIX, SCENE_LOADED_EVENT } from '@/lib/scenes/checkpointRecovery';

const TRANSFORM_DEBOUNCE_MS = DEBOUNCE_TRANSFORM_AUTOSAVE_MS;

/** Whether the project's game UI or dialogue was edited since they were loaded or saved. */
const editorDataEditedSinceLoad = () =>
  useUIBuilderStore.getState().editedSinceLoad() || useDialogueStore.getState().editedSinceLoad();

// Debounced auto-save: triggers export_scene command after inactivity
let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleAutoSave() {
  // While a project settles, keep the first deadline: pushing it back for each edit
  // would let those edits count as part of the project as it was opened.
  if (autoSaveTimer && isRecoverySettling()) return;
  if (autoSaveTimer) clearTimeout(autoSaveTimer);
  autoSaveTimer = setTimeout(() => {
    autoSaveTimer = null;
    const state = useEditorStore.getState();
    if (state.autoSaveEnabled && state.engineMode === 'edit') {
      state.saveScene();
    }
  }, TRANSFORM_DEBOUNCE_MS);
}

export function handleTransformEvent(
  type: string,
  data: Record<string, unknown>,
  _set: SetFn,
  _get: GetFn
): boolean {
  // Native gizmos and keyboard undo bypass the authoring command dispatcher.
  // Observe occurrences, not history labels: repeated edits can share labels.
  // Runtime transforms are part of the measured game, not authoring changes.
  if (useEditorStore.getState().engineMode === 'edit' && [
        'HISTORY_CHANGED', 'SELECTION_CHANGED', 'TRANSFORM_CHANGED',
        'SCENE_NODE_ADDED', 'SCENE_NODE_REMOVED', 'SCENE_NODE_UPDATED',
      ].includes(type)) {
    notifyCaptureWorkloadChange();
  }
  switch (type) {
    case 'SELECTION_CHANGED': {
      const payload = castPayload<{ selectedIds: string[]; primaryId: string | null; primaryName: string | null }>(data);
      const state = useEditorStore.getState();
      const ownName = payload.primaryId === null ? undefined : state.sceneGraph?.nodes[payload.primaryId]?.name;
      state.setSelection(
        payload.selectedIds,
        payload.primaryId,
        // The engine sends no name after a delete, and the name of the object that was
        // clicked away after a Ctrl+click.
        ownName ?? payload.primaryName
      );
      // When selection becomes empty the inspector must not show stale transform
      // data for the previously-selected entity. This covers the delete flow:
      // deleteSelectedEntities no longer clears state optimistically so we rely
      // on the WASM engine's SELECTION_CHANGED event (emitted after confirmed
      // deletion) to perform the cleanup.
      if (payload.primaryId === null) {
        useEditorStore.setState({ primaryTransform: null });
      }
      return true;
    }

    case 'SCENE_GRAPH_UPDATE': {
      const payload = castPayload<SceneGraph>(data);
      const before = useEditorStore.getState();
      if (before.engineMode === 'edit') {
        observeCaptureGraph(before.sceneGraph, payload);
      }
      // Not while a game runs: what it removes, Stop restores.
      if (before.engineMode === 'edit' && isGraphOfOpenScene()) {
        const removed = takeRemovedEntityIds(before.sceneGraph, payload);
        if (removed.length > 0) useEditorStore.setState(forgetEntities(before, removed));
        // Also disconnects the sound from the bus graph, where it would otherwise stay.
        for (const id of removed) releaseEntityAudio(id);
      }
      useEditorStore.getState().setFullGraph(payload);
      useEditorStore.getState().recomputeLightState(payload);
      const project = useEditorStore.getState();
      if (typeof project.projectId === 'string' && project.pendingGenerationProjectRevision === project.projectRevision
          && typeof project.pendingGenerationSceneRequestId === 'string'
          && project.generationSceneLoadedRequestId === project.pendingGenerationSceneRequestId
          && !project.sceneLoadError && project.isEngineAttached()) {
        // The bridge emits its full graph in PostUpdate, after the scene
        // commands and graph rebuild. The matching load receipt came first.
        useEditorStore.setState({ ...CLOSED_GENERATION_PROJECT, confirmedGenerationProjectRevision: project.projectRevision,
          confirmedGenerationSceneRequestId: project.pendingGenerationSceneRequestId, generationRecoverySaveRevision: null });
      }
      // Mark scene as modified and trigger debounced auto-save
      useEditorStore.setState({ sceneModified: true });
      scheduleAutoSave();
      // Invalidate scene context cache so the next AI call rebuilds it
      invalidateSceneCache();
      return true;
    }

    case 'SCENE_NODE_ADDED': {
      const node = castPayload<SceneNode>(data);
      useEditorStore.getState().addNode(node);
      useEditorStore.getState().onLightNodeAdded(node);
      useEditorStore.setState({ sceneModified: true });
      scheduleAutoSave();
      invalidateSceneCache(); // PF-319: AI must see new entities
      return true;
    }

    case 'SCENE_NODE_REMOVED': {
      const payload = castPayload<{ entityId: string }>(data);
      const removedNode = useEditorStore.getState().sceneGraph.nodes[payload.entityId];
      useEditorStore.getState().removeNode(payload.entityId);
      if (removedNode) {
        useEditorStore.getState().onLightNodeRemoved(removedNode.components);
      }
      // The engine never sends this event (#10576). It reports a deleted entity by
      // leaving it out of the next SCENE_GRAPH_UPDATE, which is where its data and
      // its sound are really released (#10574).
      useEditorStore.getState().setEntityAudio(payload.entityId, null);
      releaseEntityAudio(payload.entityId);
      useEditorStore.setState({ sceneModified: true });
      scheduleAutoSave();
      invalidateSceneCache(); // PF-319: AI must not see deleted entities
      return true;
    }

    case 'SCENE_NODE_UPDATED': {
      const payload = castPayload<{ entityId: string } & Partial<SceneNode>>(data);
      const { entityId, ...changes } = payload;
      useEditorStore.getState().updateNode(entityId, changes);
      useEditorStore.setState({ sceneModified: true });
      scheduleAutoSave();
      invalidateSceneCache(); // PF-319: AI must see renamed/modified entities
      return true;
    }

    /**
     * Gated on the entity for the same reason as MATERIAL_CHANGED: the resync
     * drain emits TRANSFORM_CHANGED for whichever entity an undo moved, and for
     * every entity a snapshot restore brings back, not only the selected one.
     */
    case 'TRANSFORM_CHANGED': {
      const payload = castPayload<TransformData & { entityId?: string }>(data);
      if (typeof payload.entityId !== 'string') return true;
      applyWhenPrimary(payload.entityId, () => {
        useEditorStore.getState().setPrimaryTransform(payload);
      });
      return true;
    }

    /**
     * The answer to a `get_entity_details` query (#9899). Recorded into the
     * confirmed-effect cache so the orchestrator's `observeEntity` can read the
     * engine's observed state for a spawn/transform. The engine emits this
     * only when the entity exists (engine/src/bridge/query.rs). No cached
     * reply can mean either an absent entity or a response still in flight.
     *
     * `return true` consumes the event: no store handler downstream reads it,
     * and it must not fall through to be logged as unhandled.
     */
    case 'QUERY_ENTITY_DETAILS': {
      recordEntityObservation(data);
      return true;
    }

    case 'HISTORY_CHANGED': {
      const payload = castPayload<{ canUndo: boolean; canRedo: boolean; undoDescription: string | null; redoDescription: string | null }>(data);
      useEditorStore.getState().setHistoryState(
        payload.canUndo,
        payload.canRedo,
        payload.undoDescription,
        payload.redoDescription
      );
      return true;
    }

    case 'SNAP_SETTINGS_CHANGED': {
      const payload = castPayload<SnapSettings>(data);
      useEditorStore.getState().setSnapSettings(payload);
      return true;
    }

    case 'VIEW_PRESET_CHANGED': {
      const payload = castPayload<{ preset: CameraPreset; displayName: string | null }>(data);
      useEditorStore.getState().setCurrentCameraPreset(payload.preset);
      return true;
    }

    case 'COORDINATE_MODE_CHANGED': {
      const payload = castPayload<{ mode: CoordinateMode; displayName: string }>(data);
      // Update store without sending command back (avoids infinite loop)
      useEditorStore.setState({ coordinateMode: payload.mode });
      return true;
    }

    case 'REPARENT_RESULT': {
      const payload = castPayload<{ success: boolean; entityId: string; requestId?: string | null; error?: string }>(data);
      const isReported = settleReparent(payload.requestId, payload.success, payload.error);
      if (!payload.success && !isReported) {
        console.error(
          `Failed to reparent entity ${payload.entityId}: ${payload.error}`
        );
        const name = useEditorStore.getState().sceneGraph?.nodes[payload.entityId]?.name;
        showError(`Couldn't move ${name ? `"${boundDisplayName(name)}"` : 'the object'} in the hierarchy. ${payload.error ?? 'The engine gave no reason'}.`, { id: 'reparent-refused' });
      }
      return true;
    }

    case 'ENGINE_MODE_CHANGED': {
      const payload = castPayload<{ mode: EngineMode }>(data);
      const { engineMode, sceneGraph } = useEditorStore.getState();
      if (engineMode === 'edit' && payload.mode !== 'edit') rememberEntitiesBeforePlay(sceneGraph);
      // Here, and not where the scripts start: a trigger the player stands on fires in
      // the first frame, which can be earlier. Resuming from a pause keeps the dialogue.
      if (payload.mode === 'play' && engineMode === 'edit') useDialogueStore.getState().resetRuntime();
      useEditorStore.setState({ engineMode: payload.mode });
      return true;
    }

    case 'SCENE_EXPORTED': {
      const payload = castPayload<SceneExportedDetail>(data);
      // requestId correlates this export with the caller that asked for it
      // (PF-1103). It is absent when nobody asked to be correlated, and also
      // when the running engine binary predates the change — every side effect
      // below is "the scene was exported", not "my request was answered", so
      // none of them may depend on it.
      const { json: rawJson, name, requestId } = payload;
      // A checkpoint's own export request (#10050) re-dispatches the raw
      // payload and returns immediately — it is not a user-facing save, so it
      // must NOT run through autosave/panic-recovery/prefab-fold below, or a
      // checkpoint capture would double as an (unwanted) autosave tick and
      // would consume this requestId's staged prefab snapshot before the
      // save it actually belongs to ever sees it.
      if (requestId?.startsWith(CHECKPOINT_EXPORT_PREFIX)) {
        window.dispatchEvent(new CustomEvent<SceneExportedDetail>(SCENE_EXPORTED_EVENT, { detail: payload }));
        return true;
      }
      const state = useEditorStore.getState();

      // Fold prefab instances/definitions in HERE, before any consumer below
      // sees the JSON (scene.FR-1 N1). The engine export knows nothing about
      // linked instances — they live in the prefab store, not the ECS — so
      // recovering any of these consumers (autosave, panic recovery) used to
      // silently drop every instance and override. This is the single choke
      // point every one of them passes through; `foldExportedSceneJson` owns
      // which registry snapshot it folds, and why.
      //
      // The completion mode (#9998) is folded at the same choke point and for
      // the same reason: it is frontend-only, so the engine's export never
      // carries it, and every consumer below — plus the `.forge` download and
      // the cloud PUT listening for the DOM event — must see it. Read LIVE: an
      // export answers within a frame, and the scene-switch capture that could
      // race a load always finishes before that load is dispatched. A scene
      // whose mode was never chosen passes through byte-identical.
      //
      // The game UI (#10557), the music arrangement and the dialogue (#10562) are
      // editor-only too, and are folded live like the mode. Loading a scene without
      // music clears it, and a recovery copy is all that the project has after a crash.
      //
      // The scene's id goes in too, because a UI screen can be limited to a scene (#10571).
      const json = foldSceneIdIntoSceneJson(foldDialogueIntoSceneJson(
        foldArrangementIntoSceneJson(
          foldGameUiIntoSceneJson(
            foldCompletionModeIntoSceneJson(
              foldExportedSceneJson(rawJson, requestId),
              state.sceneGraph?.completionMode,
            ),
            useUIBuilderStore.getState().serialize(),
          ),
          useMusicArrangementStore.getState().serialize(),
        ),
        useDialogueStore.getState().dialogueTrees,
      ), state.activeSceneId);

      const editorDataEdited = editorDataEditedSinceLoad();
      // The first export after opening a project shows what was opened, although the engine has reported it like edits.
      const isAsOpened = isRecoverySettling() && !editorDataEdited;
      // Before `sceneModified` is cleared below, because it decides whether to write.
      keepRecoveryCopy(json, name, state, editorDataEdited);

      if (state.autoSaveEnabled) {
        // Auto-save to localStorage with quota management and LRU eviction
        saveAutoSave(json, name);
      }
      // Write a sessionStorage backup for panic recovery (PF-823).
      // This survives page reloads within the same browser session so
      // EnginePanicRecovery can offer to restore the last known-good scene.
      try {
        sessionStorage.setItem('forge:scene-last-json', json);
      } catch {
        // sessionStorage may be unavailable (private browsing quota, etc.) — fail silently
      }
      // Reset sceneModified since the scene has been persisted (PF-528). Not in the cloud, though: only the
      // toolbar knows when it asked for that, and clears `cloudModified` in the event below.
      useEditorStore.setState({
        sceneModified: false,
        ...((state.sceneModified || editorDataEdited) && !isAsOpened && state.projectId !== null ? { cloudModified: true } : {}),
        ...(state.sceneModified && !isAsOpened ? { openSceneModified: true } : {}),
      });
      useUIBuilderStore.getState().markSaved();
      useDialogueStore.getState().markSaved();
      // Dispatch DOM event so SceneToolbar can trigger file download
      window.dispatchEvent(
        new CustomEvent<SceneExportedDetail>(SCENE_EXPORTED_EVENT, {
          detail: { json, name, requestId },
        }),
      );
      return true;
    }

    case 'SCENE_LOADED': {
      const payload = castPayload<{ name: string; requestId?: string }>(data);
      const project = useEditorStore.getState();
      const matched = typeof payload.requestId === 'string'
        && payload.requestId === project.pendingGenerationSceneRequestId
        && project.pendingGenerationProjectRevision === project.projectRevision
        && project.projectId !== null
        && project.isEngineAttached();
      // Once our receipt has arrived, a different later scene supersedes it.
      // Retire the pending id too, rather than allowing a repeat of the old
      // receipt to reopen confirmation against the newer graph.
      const superseded = typeof project.generationSceneLoadedRequestId === 'string' && !matched;
      recoverySceneLoaded();
      sceneOpened();
      useEditorStore.setState({
        sceneName: payload.name,
        // An outgoing/unversioned event cannot claim a pending project. If
        // another load follows a matching receipt, discard that receipt before
        // the graph arrives; the actual graph then belongs to the later event.
        ...(superseded && { pendingGenerationProjectRevision: null, pendingGenerationSceneRequestId: null }),
        generationSceneLoadedRequestId: matched ? payload.requestId! : null,
        confirmedGenerationProjectRevision: null,
        confirmedGenerationSceneRequestId: null,
        sceneLoadCount: useEditorStore.getState().sceneLoadCount + 1,
        // The game UI and dialogue belong to the project, and can hold edits that are
        // not saved anywhere, whichever scene was opened (#10557, #10571).
        sceneModified: editorDataEditedSinceLoad(),
        openSceneModified: false,
        primaryMaterial: null,
        primaryLight: null,
        primaryPhysics: null,
        physicsEnabled: false,
        primaryAnimation: null,
        // Every entity id in the OUTGOING scene is about to become meaningless.
        // Left behind, they keep counting toward the accessibility audit and
        // keep their Web Audio nodes attached to the bus graph.
        //
        // The incoming scene's audio comes from the JSON `loadScene` staged on
        // its way past: the engine only ever emits AUDIO_CHANGED for the
        // selected entity, so without this the scene reads as silent until the
        // user clicks each entity in turn. Empty for `new_scene`, which is
        // correct — an empty scene has no audio.
        entityAudio: takeStagedSceneAudio(),
        // completionMode (#9901) is frontend-only — the engine's
        // SceneGraphData never carries it, so setFullGraph's fallback to the
        // PREVIOUS mode (sceneGraphSlice.ts) exists precisely to survive an
        // in-place incremental rebuild of the SAME scene. SCENE_LOADED is the
        // one unambiguous "a different scene is replacing this one" boundary
        // — new_scene and a real load both emit it — so it is the one place
        // that replaces the mode explicitly rather than let it leak from
        // whatever scene was open before.
        //
        // The INCOMING scene's mode arrives here too (#9998): `dispatchSceneLoad`
        // stages it from the scene JSON (and `newScene` from its caller), the
        // same take-once handoff as the audio above. Nothing staged means a
        // legacy scene, i.e. `undefined`, which the validator treats as `win`.
        // The SCENE_GRAPH_UPDATE that follows carries no mode and so keeps
        // this one. The outgoing scene's mode edits are not steps anyone can
        // undo back to in this one, so the history resets with it.
        ...completionModeAtSceneBoundary(useEditorStore.getState().sceneGraph),
        // `gameComponentAdjustments` (PF-1148) is deliberately NOT reset here.
        // This event lands a frame after the command, and by then a caller may
        // already have marked the INCOMING scene's components
        // (`create_scene_from_description` adds them in the same task as its
        // `newScene()`). The outgoing scene's markers were dropped when the
        // engine accepted the command — `forgetOutgoingSceneAdjustments` in
        // editorStore.ts.
      });
      resetEntityAudioGraphForScene();
      invalidateSceneCache(); // PF-319: new scene = completely new context
      window.dispatchEvent(new CustomEvent(SCENE_LOADED_EVENT));
      return true;
    }

    default:
      return false;
  }
}
