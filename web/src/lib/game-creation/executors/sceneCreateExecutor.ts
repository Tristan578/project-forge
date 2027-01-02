import { z } from 'zod';
import type { ExecutorDefinition, ExecutorContext, ExecutorResult } from '../types';
import { makeStepError, successResult, failResult } from './shared';
import { waitForEngineFrame } from './engineDispatch';
import { createScene, loadProjectScenes, saveProjectScenes, snapshotStoredProjectScenes } from '@/lib/scenes/sceneManager';
import type { NewSceneRefusal } from '@/lib/scenes/newSceneRefusal';
import {
  ENGINE_THREW_RELOAD_GUIDANCE,
  EngineDispatchThrewError,
  engineThrewMessage,
} from '@/lib/scenes/engineDispatchThrew';

/**
 * World configuration used to live here and no longer does — it moved to the
 * `world_build` executor in PF-1138. `worldType`/`worldConfig` were parsed here
 * and then dropped, because there was no scene-level world build command to
 * send them to, so every generated game was an empty room.
 *
 * Camera configuration used to live here and no longer does — it moved to the
 * `camera_setup` executor in PF-1125.
 *
 * The camera branch could never work from here. Scene creation runs before any entity is
 * spawned, so there is no camera entity to configure, and the branch was gated on
 * a `cameraConfig.entityId` the GDD has no way to supply. The directive was
 * normalized, filtered, and returned as `pendingCameraConfig` for a downstream
 * consumer that was never written.
 *
 * All four fields are gone from the schema below rather than left as ignored
 * fields, deliberately: `z.object` strips unknown keys silently, so an
 * accepted-but-unused field is the exact shape of the silent-drop defect this
 * campaign exists to close. Removing them makes a mis-pointed camera step a
 * visible no-op in the step input instead of a value that vanishes mid-pipeline.
 */
const inputSchema = z.object({
  name: z.string().min(1).max(200).optional().default('Untitled Scene'),
  purpose: z.string().max(500).optional().default(''),
});

/**
 * The step error's diagnostic line for a `newScene()` that answered `false`,
 * by cause. The boolean is also `false` when there is no engine attached and
 * when browser storage refused the registry write that precedes the dispatch
 * — neither is the engine refusing, and a step log that said "Engine refused"
 * for them sent the reader to the wrong component (#10202 review).
 */
function newSceneRefusalDiagnostic(refusal: NewSceneRefusal | null): string {
  switch (refusal) {
    case 'engine_not_attached':
      return 'No engine was attached to clear the starter scene, so new_scene was never dispatched';
    case 'registry_not_cleared':
      return 'Browser storage refused to clear the prefab-instance registry, so new_scene was never dispatched';
    case 'engine_refused':
    case null:
      return 'Engine refused new_scene while clearing the starter scene';
  }
}

/**
 * What the user reads when `newScene()` threw inside the engine. The step's
 * generic `userFacingErrorMessage` ends "Please try again", which is the wrong
 * advice here: the throw can have arrived after the engine began despawning, the
 * viewport may be half-applied, and the store has locked saving. So this says
 * the engine failed and then the shared reload guidance — the sentence every
 * other scene surface shows (`sceneDispatchThrewResult`) — so the wording cannot
 * drift from them. The engine's own text stays in the step's diagnostic
 * `message`, not on this line (#10202).
 */
const ENGINE_THREW_USER_MESSAGE = `The engine failed while creating the scene. ${ENGINE_THREW_RELOAD_GUIDANCE}`;

/** How long the engine may take to leave Play. It needs a frame or two. */
const STOP_DEADLINE_MS = 5_000;

/** @returns Whether the engine is back in the editor. */
async function stopRunningGame(ctx: ExecutorContext): Promise<boolean> {
  const runs = () => ['play', 'paused'].includes(ctx.getStore().engineMode);
  if (!runs()) return true;
  ctx.getStore().stop();
  const deadline = Date.now() + STOP_DEADLINE_MS;
  while (runs()) {
    if (ctx.signal.aborted || Date.now() > deadline) return false;
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  }
  return true;
}

export const sceneCreateExecutor: ExecutorDefinition = {
  name: 'scene_create',
  inputSchema,
  userFacingErrorMessage: 'Could not create the scene. Please try again.',

  async execute(
    input: Record<string, unknown>,
    ctx: ExecutorContext,
  ): Promise<ExecutorResult> {
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) {
      return failResult(
        makeStepError(
          'INVALID_INPUT',
          parsed.error.message,
          this.userFacingErrorMessage,
        ),
      );
    }

    if (ctx.signal.aborted) {
      return failResult(
        makeStepError(
          'ABORTED',
          'Executor was aborted before running',
          this.userFacingErrorMessage,
        ),
      );
    }

    const { name } = parsed.data;

    // `create_scene` is an engine stub that rejects by design — scenes live
    // JS-side in `lib/scenes/sceneManager` — and because single dispatch returns
    // void, the rejection was unobservable and this step was a silent no-op that
    // still reported success (PF-1097).
    //
    // There is no longer a "config overlay" mode. The world system's step used
    // to land here carrying `worldType`/`worldConfig` with no scene name, which
    // is why creation was conditional; it now plans a `world_build` step that
    // spawns real geometry, so every step reaching this executor is a real scene
    // creation (PF-1138).
    //
    // A game that runs ends first. What is made during Play is gone after Stop, the new game with it.
    const gameNotStopped = () => failResult(
      ctx.signal.aborted
        ? makeStepError('ABORTED', 'Executor was aborted while the running game was stopped', this.userFacingErrorMessage)
        : makeStepError('GAME_STILL_RUNS', 'The engine did not leave Play', 'The running game could not be stopped. Press Stop, then build again.'),
    );
    if (!await stopRunningGame(ctx)) return gameNotStopped();
    // The scene that is open can have changes that are stored nowhere, and `newScene()` below ends it
    // (#10746). Before the snapshot, so that a step that fails later does not take them back.
    const notStored = await ctx.getStore().storeOpenScene();
    if (notStored !== null) {
      return failResult(
        makeStepError(
          'OPEN_SCENE_NOT_STORED',
          `The open scene was not stored, so no scene was made in its place: ${notStored}`,
          // With several scenes this can be the second one, so it does not say that nothing was built.
          `The build stopped, so that your open scene is not lost. ${notStored}`,
        ),
      );
    }
    if (ctx.signal.aborted) {
      return failResult(makeStepError('ABORTED', 'Executor was aborted while the open scene was stored', this.userFacingErrorMessage));
    }
    // Storing takes some frames, and Play can have been pressed in them (#10830).
    if (!await stopRunningGame(ctx)) return gameNotStopped();
    const projectId = ctx.getStore().projectId;
    // What was stored and what the editor listed before this step, taken before
    // anything is written (#10380). A project with no stored registry yet loads
    // as a placeholder, so the stored bytes, not the loaded project, are what a
    // failed step must put back.
    const restoreStoredRegistry = snapshotStoredProjectScenes(projectId);
    const editorScenesBefore = ctx.getStore().scenes ?? [];
    const editorActiveSceneBefore = ctx.getStore().activeSceneId ?? null;
    const project = loadProjectScenes(projectId);
    // `ctx.projectType` is the GDD's statement of the game's dimension — the
    // scene is created FOR that game, so it states that type (#10227). The
    // store's mirror may still be at its 3D default this early in the
    // pipeline, which is why the plan's value is the right one here.
    const { project: withScene, sceneId } = createScene(project, name, ctx.projectType);
    // The registry as it was before this step wrote to it, so a `newScene()` that
    // throws or is refused can put it back (#10380): the engine never created the
    // scene, so the registry must not keep an entry for it.
    const rollbackRegistry = (): void => {
      try {
        restoreStoredRegistry();
        ctx.getStore().setScenes(editorScenesBefore, editorActiveSceneBefore);
      } catch {
        // Best effort: the step is already failing, and its own error is the one
        // the user needs. A refused restore must not replace it.
      }
    };
    saveProjectScenes({ ...withScene, activeSceneId: sceneId }, projectId);
    ctx.getStore().setScenes(
      withScene.scenes.map((s) => ({ id: s.id, name: s.name, isStartScene: s.isStartScene })),
      sceneId,
    );
    // Clear the starter scene (Ground/Player/Sun from the engine's Startup
    // `setup_scene`) so the generated game is not stacked on top of it.
    // `new_scene` despawns deletable entities and resets editor state; it does
    // not re-run `setup_scene`.
    //
    // Through the store, not `dispatchCommand`: `sceneSlice.newScene` also drops
    // any scene audio staged by a `loadScene` the engine never confirmed
    // (`clearStagedSceneAudio`). A raw dispatch skips that, and the stash would
    // then be adopted by the SCENE_LOADED this very command emits — attaching the
    // old scene's sounds to the generated game's fresh entity ids. Both paths
    // reach the same `_dispatchCommand`, so the engine sees no difference.
    //
    // Phase 1 runs before Phase 3, so this despawn cannot wipe the world
    // geometry `world_build` spawns — that ordering is why the geometry is a
    // separate step rather than part of this one.
    //
    // `newScene()` returns false when the engine refuses to clear the starter
    // scene. Discarding it (this executor's own PF-1097 defect, one layer up)
    // reports a created scene the engine never emptied, so every later step
    // then stacks the generated game on top of Ground/Player/Sun. Fail the step
    // instead — the same false-success class this campaign's acceptance
    // criterion 3 targets (#10056).
    //
    // The brief's completion mode (#9998) rides on this call: `new_scene`
    // emits the SCENE_LOADED that sets the incoming scene's mode, so the mode
    // is staged for it here rather than written to the store before it (where
    // that same event would wipe it). No brief, or a brief with no mode, opens
    // a legacy `win` scene — never whatever the previous scene had.
    //
    // The store names WHY it answered `false` (`newSceneRefusal()`, read
    // synchronously right after the call); the step error carries that cause
    // rather than blaming the engine for a storage refusal or an engine that
    // has not attached yet (#10202 review).
    //
    // `newScene()` THROWS `EngineDispatchThrewError` when the engine call
    // threw — after the store has locked every save path, because the throw can
    // arrive once the engine has already begun despawning (#10202). That is not
    // a refusal and it is not retryable: `planBuilder` gives this step
    // `maxRetries: 1`, so letting it escape to the pipeline runner's generic
    // catch (`retryable: true`) dispatched `new_scene` a second time against an
    // engine that had already thrown mid-apply, with saves locked. Fail the step
    // typed and non-retryable instead — the chat tools' `new_scene` narrows the
    // same way. Anything else `newScene()` throws (a storage write refused, a
    // subscriber that threw) set no lockout and is no engine report, so it is
    // rethrown to the runner's catch unchanged.
    const store = ctx.getStore();
    let cleared: boolean;
    try {
      cleared = store.newScene({ completionMode: ctx.gdd?.completionMode });
    } catch (error) {
      // Only the engine's own throw says the scene was never created. Any other
      // throw can come after the engine accepted it (a subscriber, a storage
      // write), so the registry entry stays to match the engine (#10380).
      if (!(error instanceof EngineDispatchThrewError)) throw error;
      rollbackRegistry();
      return failResult(
        makeStepError(
          'ENGINE_DISPATCH_THREW',
          engineThrewMessage('A new scene could not be created', error),
          ENGINE_THREW_USER_MESSAGE,
          false,
        ),
      );
    }
    if (cleared === false) {
      rollbackRegistry();
      return failResult(
        makeStepError(
          'COMMAND_FAILED',
          newSceneRefusalDiagnostic(store.newSceneRefusal()),
          this.userFacingErrorMessage,
        ),
      );
    }

    // The engine starts in 3D, and this is what makes a 2D game 2D: its camera, and the axes that a
    // character moves along. Not before the open scene is gone. A plan can wait for approval, and be
    // rejected, while that scene is on screen, and a save writes the engine's type into it (#10744).
    store.setProjectType(ctx.projectType);

    // The step must not return until the engine has actually applied the
    // despawn, because JS step order is not engine frame order. `new_scene` and
    // every `spawn_entity` dispatched before the next frame land in the SAME
    // engine frame, and `apply_new_scene` despawns
    // `Query<Entity, (With<EntityId>, Without<Undeletable>)>` — every entity the
    // pipeline has spawned so far. Which of the two wins is decided by Bevy's
    // ambiguous `Update` ordering, so it is not stable across unrelated schedule
    // changes: adding one system to any unordered `Update` tuple reshuffles it.
    //
    // That is not hypothetical. It flipped on #9493 (one system added to the
    // 13-system `skeleton2d` tuple), and the live engine smoke gate went from
    // green to a scene graph holding the nine `world_build` entities plus the
    // engine's `Undeletable` Main Camera and NOTHING ELSE — all five
    // `entity_setup` spawns despawned, so the first `game_component` step failed
    // `ENTITY_NOT_FOUND`. `world_build` survived only because
    // `worldBuildExecutor` already awaits a frame; this await gives the
    // `entity_setup` cohort the same guarantee.
    await waitForEngineFrame();

    // `pendingCameraConfig` used to be returned here, described as something
    // `auto_polish` would apply "once a camera entity exists". Nothing ever read
    // it — the comment was aspirational, not a description — so it was a
    // sanitized value with no consumer, i.e. a drop with extra steps. The camera
    // directive now reaches the engine through `camera_setup`.
    return successResult({ sceneName: name });
  },
};
