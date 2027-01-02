/**
 * Event handlers for game components, game cameras, input bindings, play tick.
 */

import { setPlayerHealth } from '@/lib/gameSession/playerHealth';
import { useEditorStore, firePlayTick } from '@/stores/editorStore';
// The camera payload no longer needs a `GameCameraData` cast here: PF-1126 gave
// the camera its own parser, which owns the flat engine vocabulary and answers
// `null` for a payload it cannot read.
import { parseGameCameraWire } from '@/lib/game/gameCameraPayload';
import { parseEmittedGameComponents } from '@/lib/engine/gameComponentWire';
import { pruneEntityAdjustments } from '@/lib/engine/gameComponentCorrections';
import { useDialogueStore } from '@/stores/dialogueStore';
import { getScriptGameEventCallback } from '@/lib/scripting/useScriptRunner';
import { setCharacterGrounded } from '@/lib/scripting/groundedRegistry';
import { parseSkippedCharacters, describeSkippedCharacters } from '@/lib/engine/characterDiagnostics';
import { showPersistentError } from '@/lib/toast';
import { castPayload, type SetFn, type GetFn } from './types';
import { applyWhenPrimary } from './primaryGate';
import {
  mergePlayTickDelta,
  replacePlayTickSnapshot,
  type PlayTickDeltaPayload,
  type PlayTickFrame,
} from './playTickSnapshot';

// The snapshot state and its reset live in `playTickSnapshot.ts` (which
// imports nothing) so `useEngine.ts` can reset it on engine reset/recovery
// without an import cycle. Re-exported here for the hub and for tests.
export { resetPlayTickSnapshot } from './playTickSnapshot';

// Selection descriptions are reported synchronously even though primaryId is
// batched. Stamp only the described entity after the scene receipt; an
// unrecognized camera mode is not proof of absence.
function noteCameraSelectionReport(entityId: string, target: { targetEntity: string | null } | null): void {
  const state = useEditorStore.getState();
  if (state.cameraScenePending || state.describedId !== entityId ||
      state.descriptionRevision <= state.cameraSceneDescriptionFloor) return;
  useEditorStore.setState({
    cameraSelectionReport: target === null ? null : { entityId, descriptionRevision: state.descriptionRevision, targetEntity: target.targetEntity },
  });
}

export function handleGameEvent(
  type: string,
  data: Record<string, unknown>,
  _set: SetFn,
  _get: GetFn
): boolean {
  switch (type) {
    case 'GAME_COMPONENT_CHANGED': {
      const raw = castPayload<{ entityId: string; components?: unknown }>(data);
      // The engine sends its own `GameComponentData`, which is an internally-tagged
      // serde enum — flat, with engine field names. It is NOT the store's nested
      // shape, so it must not be cast into one — a cast type-checks and is wrong
      // at runtime, which is the bug this replaced; see `parseEmittedGameComponents`.
      const components = parseEmittedGameComponents(raw.components);
      const payload = { entityId: raw.entityId, components };
      const state = useEditorStore.getState();
      // Update allGameComponents
      const newAll = { ...state.allGameComponents, [payload.entityId]: payload.components };
      // An adjustment marker (PF-1148) says "this field holds X because you asked
      // for Y". Undo, a play session and a collab sync move values through the
      // engine without the store action that clears markers, so the engine's own
      // report is where a marker whose field no longer holds X is dropped — a
      // marker on a value it does not describe is a false report. A scene
      // replacement is not left to this: the same id can come back holding the
      // same value, so every marker goes when the engine accepts the command
      // (`forgetOutgoingSceneAdjustments` in editorStore.ts).
      const adjustments = pruneEntityAdjustments(state.gameComponentAdjustments, payload.entityId, components);
      useEditorStore.setState({
        allGameComponents: newAll,
        // Written only when something was dropped, so an echo of the values the
        // store already holds does not re-render every marker's reader.
        ...(adjustments !== state.gameComponentAdjustments ? { gameComponentAdjustments: adjustments } : {}),
      });
      applyWhenPrimary(payload.entityId, () => {
        useEditorStore.setState({ primaryGameComponents: payload.components });
      });
      return true;
    }

    case 'GAME_CAMERA_CHANGED': {
      // The engine answers in its own flat vocabulary (`offset`, `damping`,
      // `eyeHeight`, …). Casting `payload.mode` into the union hid every one of
      // those params AND made an engine-side rename invisible to the type
      // checker. A null parse means "unrecognized mode", NOT "clear the camera".
      const parsed = parseGameCameraWire(data);
      const payload = castPayload<{ entityId: string }>(data);
      // `castPayload` is an unchecked assertion, and this id becomes a KEY in
      // `allGameCameras`. An absent one would key the record under the string
      // "undefined", which no `primaryId` ever equals — so the inspector would
      // read null while the store held the camera under a phantom entity.
      if (typeof payload.entityId !== 'string' || payload.entityId === '') return true;
      if (!parsed) { noteCameraSelectionReport(payload.entityId, null); return true; }
      useEditorStore.getState().setEntityGameCamera(payload.entityId, parsed);
      noteCameraSelectionReport(payload.entityId, { targetEntity: parsed.targetEntity ?? null });
      return true;
    }

    case 'GAME_CAMERA_REMOVED': {
      const payload = castPayload<{ entityId: string }>(data);
      if (typeof payload.entityId !== 'string' || payload.entityId === '') return true;
      useEditorStore.getState().setEntityGameCamera(payload.entityId, null);
      noteCameraSelectionReport(payload.entityId, { targetEntity: null });
      return true;
    }

    case 'ACTIVE_GAME_CAMERA_CHANGED': {
      const payload = castPayload<{ entityId: string | null }>(data);
      useEditorStore.getState().setActiveGameCameraId(payload.entityId);
      return true;
    }

    case 'PLAY_TICK': {
      // A full frame replaces the delta snapshot (keyframe); the full payload
      // goes on unchanged. See `playTickSnapshot.ts`.
      const payload = castPayload<PlayTickFrame>(data);
      replacePlayTickSnapshot(payload);
      useDialogueStore.getState().nextFrame();
      firePlayTick(payload);
      return true;
    }

    case 'PLAY_TICK_DELTA': {
      // The engine's per-frame Play event (#10375). Merged onto the snapshot
      // and handed on as the same full frame `PLAY_TICK` carries, so
      // `useScriptRunner` and `playTickBus` never see a delta. Fires for an
      // empty delta too — see `mergePlayTickDelta`.
      useDialogueStore.getState().nextFrame();
      firePlayTick(mergePlayTickDelta(castPayload<PlayTickDeltaPayload>(data)));
      return true;
    }

    case 'GAME_EVENT': {
      // Per-frame game events drained from the engine runtime (win, collectible
      // pickup, …). game_win flips the store flag (drives the HUD win overlay);
      // all events are forwarded to the script worker so forge.game.onWin fires.
      const payload = castPayload<{ eventName: string; sourceEntityId: string | null; targetEntityId: string | null }>(data);
      if (payload.eventName === 'game_win') {
        const { gameWon, setGameWon } = useEditorStore.getState();
        // The scripts hear of a win once. One that won first has told them already
        // (`game_win` in `useScriptRunner.ts`); `play()` and `stop()` clear the flag.
        if (gameWon) return true;
        setGameWon(true);
      }
      // A Dialogue Trigger names its tree as the target. One that fired in the last frame
      // before Stop must not open a dialogue in the next session.
      if (payload.eventName === 'dialogue_trigger' && payload.targetEntityId
        && useEditorStore.getState().engineMode !== 'edit') {
        const { sceneGraph: { nodes }, allGameComponents } = useEditorStore.getState();
        const { sourceEntityId } = payload;
        const name = sourceEntityId !== null && Object.hasOwn(nodes, sourceEntityId) ? nodes[sourceEntityId].name : undefined;
        // The engine never fires such a trigger again in this game.
        const firesOnce = sourceEntityId !== null && Object.hasOwn(allGameComponents, sourceEntityId)
          && allGameComponents[sourceEntityId].some((component) => component.type === 'dialogueTrigger' && component.dialogueTrigger.oneShot);
        useDialogueStore.getState().triggerDialogue(payload.targetEntityId, name, firesOnce ? sourceEntityId : undefined);
      }
      getScriptGameEventCallback()?.(payload);
      return true;
    }

    case 'PLAYER_HEALTH_CHANGED':
      setPlayerHealth(castPayload<{ current: unknown; max: unknown }>(data));
      return true;

    case 'CHARACTER_GROUNDED_CHANGED': {
      // Rapier decides ground contact inside the character sweep (PF-1214) and
      // the play-tick wire carries transforms only, so this event is the sole
      // path by which a script can tell a jump from a fall. The engine emits
      // CHANGES, never a per-frame flood, so the mirror has to be kept.
      const payload = castPayload<{ entityId: string; grounded: boolean }>(data);
      // `castPayload` is an unchecked assertion and this id becomes a KEY in
      // the mirror: an absent one would file the contact under the string
      // "undefined", where no script would ever find it.
      if (typeof payload.entityId !== 'string' || payload.entityId === '') return true;
      // Strict `=== true`: anything else means "not standing on something", so
      // a mismatched engine build cannot make thin air walkable.
      setCharacterGrounded(payload.entityId, payload.grounded === true);
      return true;
    }

    case 'CHARACTER_CONTROLLER_DIAGNOSTICS': {
      // A character with no collider is never CONSIDERED by the attach query,
      // so it produces no error, no rejected command and no
      // CHARACTER_GROUNDED_CHANGED — nothing on this wire tells it apart from a
      // working character. This event is the entire in-product signal, and the
      // engine writes it on every 3D Edit->Play transition, so this arm fires at
      // play start (PF-1214, review finding #2).
      const skipped = parseSkippedCharacters(data);
      if (skipped === null) {
        // Handled — the name is ours — but say so, because a payload shape we
        // cannot read means the engine binary is ahead of this bundle and the
        // player is getting silence where a warning was due.
        console.warn(
          '[gameEvents] CHARACTER_CONTROLLER_DIAGNOSTICS payload was unreadable; ' +
            'characters skipped for want of a collider will not be reported.'
        );
        return true;
      }
      // Changes-only, and the change to an EMPTY list is how this learns a
      // scene was repaired. There is nothing to show for it: this toast is
      // dismissed by hand, so "fixed" is simply the absence of the next one.
      if (skipped.length === 0) return true;
      const { nodes } = useEditorStore.getState().sceneGraph;
      // Persistent, not the 4s default. The message names entities and asks for
      // a two-step fix in the Inspector, and the engine emits this diagnostic
      // only on an Edit->Play transition — so a toast that self-dismisses takes
      // the only copy of the instructions with it and cannot be recalled without
      // stopping and pressing Play again.
      showPersistentError(
        describeSkippedCharacters(skipped, entityId =>
          Object.hasOwn(nodes, entityId) ? nodes[entityId].name : undefined
        )
      );
      return true;
    }

    default:
      return false;
  }
}
