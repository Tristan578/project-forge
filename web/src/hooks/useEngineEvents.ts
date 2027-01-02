/**
 * Hook for receiving and dispatching engine events from/to Rust.
 *
 * This hook connects the WASM module's event callback to the Zustand store,
 * translating Rust events into React state updates.
 */

import { useEffect, useCallback, useSyncExternalStore } from 'react';
import { useEditorStore, setCommandDispatcher, setCommandBatchDispatcher } from '@/stores/editorStore';
import {
  handleTransformEvent,
  handleMaterialEvent,
  handlePhysicsEvent,
  handleAudioEvent,
  handleAnimationEvent,
  handleGameEvent,
  handleSpriteEvent,
  handleParticleEvent,
  handlePerformanceEvent,
  handleEditModeEvent,
  handleRenderErrorEvent,
  resetPlayTickSnapshot,
} from './events';
import { offerEngineAnswer } from '@/lib/engine/engineAnswers';
import { THROTTLED_EVENTS } from './events/throttledEvents';
import { createSelectionBatcher, type SelectionPayload } from './selectionBatcher';
import { createPlayModeThrottle } from '@/lib/throttle/playModeThrottle';
import { ENGINE_GLOBAL_TIMEOUT_MS } from '@/lib/config/timeouts';
import { captureMessage } from '@/lib/monitoring/sentry-client';
import { getEngineRecoveryCount, onEngineRecovered, onEngineReset, type BatchResult, type CommandResponse } from './useEngine';

/**
 * Coerce whatever `handle_command` returned into a `CommandResponse`.
 *
 * Only an explicit `success: false` counts as a rejection. Anything else —
 * including `undefined` from an older engine build or a test double — is
 * treated as success, so widening the return type cannot invent failures the
 * engine never reported.
 */
function normalizeCommandResponse(raw: unknown): CommandResponse {
  if (raw !== null && typeof raw === 'object' && (raw as CommandResponse).success === false) {
    return { success: false, error: (raw as CommandResponse).error };
  }
  return { success: true };
}

interface EngineModule {
  set_event_callback?: (callback: (event: unknown) => void) => void;
  handle_command?: (command: string, payload: unknown) => unknown;
  handle_command_batch?: (batch: unknown) => unknown;
}

interface UseEngineEventsOptions {
  wasmModule: EngineModule | null;
}

/** How every command of `engine/src/core/commands` is refused before the engine's first frame. */
const NOT_STARTED = 'PendingCommands resource not initialized';

/**
 * Whether the engine has started far enough to take commands.
 *
 * `init_engine` returns while the graphics device is still being set up. The engine's
 * startup systems, which connect the command queue, run some frames later. `get_mode`
 * changes nothing, and it is refused in the same way as any other command until then.
 */
function engineTakesCommands(engine: EngineModule): boolean {
  if (!engine.handle_command) return true;
  try {
    return !normalizeCommandResponse(engine.handle_command('get_mode', {})).error?.includes(NOT_STARTED);
  } catch {
    // Not a refusal, so waiting would not help. The commands report their own errors.
    return true;
  }
}

let activeEngineEventOwner: { release?: () => void } | null = null;

/**
 * Hook that connects WASM events to the Zustand store.
 * Should be called once at the app level after WASM is loaded.
 */
export function useEngineEvents({ wasmModule }: UseEngineEventsOptions): void {
  const recovery = useSyncExternalStore(onEngineRecovered, getEngineRecoveryCount, () => 0);
  // Create command dispatcher.
  //
  // The engine answers every command with a CommandResponse and rejects a
  // number of them by design (the multi-scene stubs, unknown commands, invalid
  // payloads). Returning that answer instead of discarding it is what lets
  // `setCommandDispatcher` surface a rejection — see PF-1098. The batch path
  // below has always returned its results, which is why a rejection there was
  // noticed and the single-dispatch equivalent was not.
  const dispatchCommand = useCallback(
    (command: string, payload: unknown): CommandResponse => {
      if (!wasmModule?.handle_command) {
        return { success: false, error: 'Engine is not loaded' };
      }
      try {
        return normalizeCommandResponse(wasmModule.handle_command(command, payload));
      } catch (error) {
        console.error(`Error dispatching command '${command}':`, error);
        // A throw is not a refusal: `handle_command` dispatches before it
        // serializes its answer, so the command may already have taken effect.
        // `threw` is what lets the store tell the two apart.
        return { success: false, error: error instanceof Error ? error.message : String(error), threw: true };
      }
    },
    [wasmModule]
  );

  const dispatchCommandBatch = useCallback(
    (commands: Array<{ command: string; payload?: unknown }>): BatchResult => {
      if (commands.length > 256) {
        console.error(`Batch size ${commands.length} exceeds limit of 256`);
        return { success: false, results: [] };
      }
      if (wasmModule?.handle_command_batch) {
        try {
          const results = wasmModule.handle_command_batch(commands) as Array<{ success: boolean; error?: string }>;
          return {
            success: results.every((r) => r.success),
            results,
          };
        } catch (error) {
          console.error('Error dispatching command batch:', error);
          // Unlike the two refusals around it, the batch WAS sent, and the
          // engine runs all of it before serializing the answers.
          return { success: false, results: [], threw: true };
        }
      }
      return { success: false, results: [] };
    },
    [wasmModule],
  );

  // The callback, the readiness wait and the installed command dispatcher share
  // one lifetime. A later mount replaces the owner even if its older cleanup
  // runs later (for example replacing the module or overlapping editor mounts).
  useEffect(() => {
    if (!wasmModule) return;
    // A second mounted editor may start waiting for its own engine before the
    // first editor's React cleanup fires. Retire that previous attachment now.
    const previousOwner = activeEngineEventOwner;
    const owner: { release?: () => void } = {};
    activeEngineEventOwner = owner;
    previousOwner?.release?.();
    const isCurrent = () => activeEngineEventOwner === owner;
    const retire = () => {
      if (isCurrent()) activeEngineEventOwner = null;
    };

    // Batch rapid SELECTION_CHANGED events into a single store update.
    // When an entity is selected, the Rust bridge emits SELECTION_CHANGED
    // followed immediately by 15+ component-data events in the same tick.
    // Each WASM→JS call crosses the boundary synchronously, so we coalesce
    // them with queueMicrotask and only apply the final payload.
    const selectionBatcher = createSelectionBatcher((batchedPayload: SelectionPayload) => {
      if (!isCurrent()) return;
      const set = useEditorStore.setState;
      const get = useEditorStore.getState;
      handleTransformEvent('SELECTION_CHANGED', batchedPayload as unknown as Record<string, unknown>, set, get);
    });

    // Throttle instances for high-frequency play-mode events.
    // One shared throttle is sufficient because all throttled events are
    // display-only updates that share the same 10fps budget.
    const playThrottle = createPlayModeThrottle(100);

    const handleEvent = (rawEvent: unknown) => {
      if (!isCurrent()) return;
      const parsedEvent = rawEvent as { type: string; payload: Record<string, unknown> };
      const { type, payload } = parsedEvent;
      const wasAwaited = offerEngineAnswer(type, payload);

      // Intercept SELECTION_CHANGED and route through the batcher so that
      // rapid back-to-back emissions (one per selection request) coalesce
      // into a single Zustand setState call.
      if (type === 'SELECTION_CHANGED') {
        // Not batched: the engine reports the components of this object next, in the
        // same tick, and this must not wipe what those reports write (#10665).
        useEditorStore.getState().describeObject((payload as unknown as SelectionPayload).primaryId);
        selectionBatcher.batch(payload as unknown as SelectionPayload);
        return;
      }

      // On mode transitions reset the throttle so the inspector immediately
      // reflects the current engine state after switching back to edit mode.
      if (type === 'ENGINE_MODE_CHANGED') {
        playThrottle.reset();
        // The reconstituted PLAY_TICK_DELTA frame (#10375, gameEvents.ts) is
        // valid only inside one continuous Play run. The engine empties its
        // own delta cache at two sites: `emit_play_tick_system` clears it on
        // every frame it runs outside Play, and `apply_mode_change_requests`
        // clears it in its Stop and Pause arms, on the transition itself, so a
        // leave-and-return applied in one update still yields a full first
        // frame (`core/play_tick_delta.rs`). Drop the snapshot on every
        // transition OUT of Play (edit or paused) so the two caches stay
        // aligned; otherwise an entity from the previous run would ride into
        // the next until the engine happened to mention it again.
        if (payload.mode !== 'play') {
          resetPlayTickSnapshot();
        }
      }

      const set = useEditorStore.setState;
      const get = useEditorStore.getState;

      // Throttle high-frequency runtime events during play/paused mode to 10fps.
      // This prevents 60fps Bevy ticks from driving 60fps React re-renders for
      // data the user cannot perceive faster than ~10fps in the inspector.
      if (THROTTLED_EVENTS.has(type)) {
        const { engineMode } = useEditorStore.getState();
        const isPlayMode = engineMode === 'play' || engineMode === 'paused';
        if (!playThrottle.shouldUpdate(isPlayMode)) {
          return;
        }
      }

      // Delegate to domain handlers (return true if handled)
      if (handleTransformEvent(type, payload, set, get)) return;
      if (handleMaterialEvent(type, payload, set, get)) return;
      if (handlePhysicsEvent(type, payload, set, get)) return;
      if (handleAudioEvent(type, payload, set, get)) return;
      if (handleAnimationEvent(type, payload, set, get)) return;
      if (handleGameEvent(type, payload, set, get)) return;
      if (handleSpriteEvent(type, payload, set, get)) return;
      if (handleParticleEvent(type, payload, set, get)) return;
      if (handlePerformanceEvent(type, payload, set, get)) return;
      if (handleEditModeEvent(type, payload, set, get)) return;
      if (handleRenderErrorEvent(type, payload, set, get)) return;

      // The answer to `get_mode`, which `engineTakesCommands` asks. Changes come as ENGINE_MODE_CHANGED.
      if (type === 'ENGINE_MODE') return;

      if (!wasAwaited) console.warn('Unknown engine event:', type);
    };

    // A callback registered against a (re)initialised engine starts from no
    // frame: the engine's delta cache is empty after `init_engine` and a
    // re-initialisation emits no mode event, so nothing else would drop a
    // snapshot left from before (#10375). `resetEngine` also clears it, and
    // the recovery revision re-runs this effect even for a cached module.
    resetPlayTickSnapshot();
    wasmModule.set_event_callback?.(handleEvent);

    // Attaching replays a deferred scene once, after the engine accepts commands.
    // Register the event callback first, so startup and replay use this owner.
    let release: (() => void) | undefined;
    let frame: number | undefined;
    let late: ReturnType<typeof setTimeout> | undefined;
    const attach = () => {
      if (!isCurrent()) return;
      release = setCommandDispatcher(dispatchCommand, retire);
      owner.release = release;
      if (isCurrent()) setCommandBatchDispatcher(wasmModule.handle_command_batch ? dispatchCommandBatch : undefined);
    };
    if (engineTakesCommands(wasmModule)) {
      attach();
    } else {
      frame = requestAnimationFrame(function ask() {
        if (!isCurrent()) return;
        if (engineTakesCommands(wasmModule)) {
          clearTimeout(late);
          attach();
        } else {
          frame = requestAnimationFrame(ask);
        }
      });
      late = setTimeout(() => {
        if (isCurrent()) captureMessage('The engine still refuses commands long after init_engine', 'warning');
      }, ENGINE_GLOBAL_TIMEOUT_MS);
    }
    const dispose = () => {
      retire();
      if (frame !== undefined) cancelAnimationFrame(frame);
      clearTimeout(late);
      release?.();
      // WASM accepts a function (not a nullable callback); all callbacks,
      // including already queued selection microtasks, are inert after retire.
      // Do not overwrite the callback here: it may belong to a newer mount.
    };
    const unsubscribeReset = onEngineReset(dispose);
    return () => { unsubscribeReset(); dispose(); };
  }, [wasmModule, dispatchCommand, dispatchCommandBatch, recovery]);
}
