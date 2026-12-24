import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useEngineEvents } from '../useEngineEvents';
import { useEditorStore, setCommandDispatcher, setCommandBatchDispatcher, firePlayTick } from '@/stores/editorStore';
import { captureMessage } from '@/lib/monitoring/sentry-client';
import { ENGINE_GLOBAL_TIMEOUT_MS } from '@/lib/config/timeouts';
import * as events from '../events';

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: {
    setState: vi.fn(),
    getState: vi.fn(),
  },
  setCommandDispatcher: vi.fn(),
  setCommandBatchDispatcher: vi.fn(),
  firePlayTick: vi.fn(),
}));

// The real `gameEvents` module reaches these on import; both are stubbed the
// same way `events/__tests__/gameEvents.test.ts` stubs them, so this file does
// not drag the React script-runner hook or sonner into a hub test.
vi.mock('@/lib/scripting/useScriptRunner', () => ({
  getScriptGameEventCallback: vi.fn(() => null),
}));
vi.mock('@/lib/monitoring/sentry-client', () => ({ captureMessage: vi.fn(), captureException: vi.fn(), addBreadcrumb: vi.fn(), setTag: vi.fn() }));
vi.mock('@/lib/toast', () => ({
  showError: vi.fn(),
  showPersistentError: vi.fn(),
  showSuccess: vi.fn(),
  showInfo: vi.fn(),
}));

// Every domain handler is a mock EXCEPT the game handler, which is the real
// module. The PLAY_TICK_DELTA tests below (#10375) assert that a frame REACHES
// `firePlayTick`; a routing assertion against a mock that answers `true` would
// prove only that the mock was called, which is how a dropped frame stayed
// invisible to this suite in the first place.
vi.mock('../events', async () => {
  const game = await vi.importActual<typeof import('../events/gameEvents')>('../events/gameEvents');
  return {
    handleTransformEvent: vi.fn().mockReturnValue(false),
    handleMaterialEvent: vi.fn().mockReturnValue(false),
    handlePhysicsEvent: vi.fn().mockReturnValue(false),
    handleAudioEvent: vi.fn().mockReturnValue(false),
    handleAnimationEvent: vi.fn().mockReturnValue(false),
    handleGameEvent: game.handleGameEvent,
    resetPlayTickSnapshot: game.resetPlayTickSnapshot,
    handleSpriteEvent: vi.fn().mockReturnValue(false),
    handleParticleEvent: vi.fn().mockReturnValue(false),
    handlePerformanceEvent: vi.fn().mockReturnValue(false),
    handleEditModeEvent: vi.fn().mockReturnValue(false),
    handleRenderErrorEvent: vi.fn().mockReturnValue(false),
  };
});

describe('useEngineEvents', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let wasmModule: any;

  beforeEach(() => {
    vi.clearAllMocks();
    wasmModule = {
      set_event_callback: vi.fn(),
      handle_command: vi.fn(),
      handle_command_batch: vi.fn(),
    };
    
    // Silence console.warn for unknown events
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('registers command dispatcher on mount', () => {
    renderHook(() => useEngineEvents({ wasmModule }));
    expect(setCommandDispatcher).toHaveBeenCalled();
    
    // Test that the dispatcher works
    const dispatcher = vi.mocked(setCommandDispatcher).mock.calls[0][0];
    dispatcher('test_command', { foo: 'bar' });
    expect(wasmModule.handle_command).toHaveBeenCalledWith('test_command', { foo: 'bar' });
  });

  // `init_engine` returns before the engine's startup systems have run, and until
  // then the engine refuses every command. The scene of a project that is opened by
  // its address is replayed as the dispatcher attaches, once (#10659).
  describe('while the engine starts', () => {
    const NOT_STARTED = { success: false, error: 'PendingCommands resource not initialized' };

    beforeEach(() => { vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] }); });
    afterEach(() => { vi.useRealTimers(); });

    it('attaches the dispatchers only when the engine takes commands', () => {
      wasmModule.handle_command.mockReturnValue(NOT_STARTED);
      renderHook(() => useEngineEvents({ wasmModule }));
      for (let frame = 0; frame < 20; frame += 1) vi.advanceTimersToNextFrame();
      expect(setCommandDispatcher).not.toHaveBeenCalled();
      expect(setCommandBatchDispatcher).not.toHaveBeenCalled();
      // Its events arrive from the first frame on.
      expect(wasmModule.set_event_callback).toHaveBeenCalledTimes(1);

      wasmModule.handle_command.mockReturnValue({ success: true });
      vi.advanceTimersToNextFrame();
      expect(setCommandDispatcher).toHaveBeenCalledTimes(1);
      expect(setCommandBatchDispatcher).toHaveBeenCalledTimes(1);

      const asked = wasmModule.handle_command.mock.calls.length;
      vi.advanceTimersToNextFrame();
      expect(wasmModule.handle_command).toHaveBeenCalledTimes(asked);
      expect(setCommandDispatcher).toHaveBeenCalledTimes(1);
    });

    it('asks only with a command that changes nothing', () => {
      wasmModule.handle_command.mockReturnValue(NOT_STARTED);
      renderHook(() => useEngineEvents({ wasmModule }));
      vi.advanceTimersToNextFrame();
      expect(new Set(wasmModule.handle_command.mock.calls.map(([command]: [string]) => command))).toEqual(new Set(['get_mode']));
    });

    it('attaches nothing after the editor was closed', () => {
      wasmModule.handle_command.mockReturnValue(NOT_STARTED);
      const { unmount } = renderHook(() => useEngineEvents({ wasmModule }));
      unmount();
      wasmModule.handle_command.mockReturnValue({ success: true });
      vi.advanceTimersByTime(ENGINE_GLOBAL_TIMEOUT_MS * 3);
      expect(setCommandDispatcher).not.toHaveBeenCalled();
      expect(captureMessage).not.toHaveBeenCalled();
    });

    it('reports an engine that never starts once, and goes on asking', () => {
      wasmModule.handle_command.mockReturnValue(NOT_STARTED);
      renderHook(() => useEngineEvents({ wasmModule }));
      vi.advanceTimersByTime(ENGINE_GLOBAL_TIMEOUT_MS * 3);
      expect(captureMessage).toHaveBeenCalledTimes(1);
      wasmModule.handle_command.mockReturnValue({ success: true });
      vi.advanceTimersToNextFrame();
      expect(setCommandDispatcher).toHaveBeenCalledTimes(1);
    });

    it('reports nothing about an engine that starts', () => {
      wasmModule.handle_command.mockReturnValueOnce(NOT_STARTED).mockReturnValue({ success: true });
      renderHook(() => useEngineEvents({ wasmModule }));
      vi.advanceTimersByTime(ENGINE_GLOBAL_TIMEOUT_MS * 3);
      expect(setCommandDispatcher).toHaveBeenCalledTimes(1);
      expect(captureMessage).not.toHaveBeenCalled();
    });

    it('is refused in the words that the engine uses', () => {
      const commands = readFileSync(resolve(__dirname, '../../../../engine/src/core/commands/mod.rs'), 'utf8');
      expect(commands).toContain(`Err("${NOT_STARTED.error}".to_string())`);
      expect(commands).toContain('"get_mode" => handle_query(QueryRequest::EngineMode)');
    });
  });

  it('catches and logs errors during command dispatch', () => {
    wasmModule.handle_command.mockImplementation(() => { throw new Error('WASM crash'); });
    renderHook(() => useEngineEvents({ wasmModule }));
    
    const dispatcher = vi.mocked(setCommandDispatcher).mock.calls[0][0];
    dispatcher('crash_command', {});
    
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("Error dispatching command 'crash_command':"), 
      expect.any(Error)
    );
  });

  // The engine answers every command with a CommandResponse and rejects a
  // number of them by design. Discarding that answer here is what made every
  // single-dispatch call site blind to a rejection (PF-1098).
  it('returns the engine response so a rejection can be observed', () => {
    wasmModule.handle_command.mockReturnValue({ success: false, error: 'Not yet implemented: switch_scene' });
    renderHook(() => useEngineEvents({ wasmModule }));

    const dispatcher = vi.mocked(setCommandDispatcher).mock.calls[0][0];

    expect(dispatcher('switch_scene', {})).toEqual({
      success: false,
      error: 'Not yet implemented: switch_scene',
    });
  });

  it('reports failure when dispatch throws', () => {
    wasmModule.handle_command.mockImplementation(() => { throw new Error('WASM crash'); });
    renderHook(() => useEngineEvents({ wasmModule }));

    const dispatcher = vi.mocked(setCommandDispatcher).mock.calls[0][0];

    // `threw`: the engine may have acted before the throw, so this is not a
    // refusal, and the store must be able to tell the two apart.
    expect(dispatcher('crash_command', {})).toEqual({ success: false, error: 'WASM crash', threw: true });
  });

  it('reports failure when the engine exposes no handle_command', () => {
    const moduleWithoutDispatch = { set_event_callback: vi.fn() };
    renderHook(() => useEngineEvents({ wasmModule: moduleWithoutDispatch }));

    const dispatcher = vi.mocked(setCommandDispatcher).mock.calls[0][0];

    expect(dispatcher('spawn_entity', {})).toEqual({ success: false, error: 'Engine is not loaded' });
  });

  it('treats a non-CommandResponse return as success', () => {
    // An older engine build (or any test double) returns undefined. Absence of
    // a response is not evidence of rejection — reading it as one would fire a
    // false alarm on every dispatch.
    wasmModule.handle_command.mockReturnValue(undefined);
    renderHook(() => useEngineEvents({ wasmModule }));

    const dispatcher = vi.mocked(setCommandDispatcher).mock.calls[0][0];

    expect(dispatcher('spawn_entity', {})).toEqual({ success: true });
  });

  it('registers event callback with WASM', () => {
    renderHook(() => useEngineEvents({ wasmModule }));
    expect(wasmModule.set_event_callback).toHaveBeenCalled();
  });

  it('delegates parsed events to domain handlers', () => {
    renderHook(() => useEngineEvents({ wasmModule }));
    const callback = wasmModule.set_event_callback.mock.calls[0][0];

    // Simulate an event that the transform handler understands
    vi.mocked(events.handleTransformEvent).mockReturnValueOnce(true);
    callback({ type: 'entity_moved', payload: { id: '1', position: [0, 1, 0] } });

    expect(events.handleTransformEvent).toHaveBeenCalledWith(
      'entity_moved', 
      { id: '1', position: [0, 1, 0] },
      useEditorStore.setState,
      useEditorStore.getState
    );
    
    // It should stop after the first handler returns true, so material handler shouldn't be called
    expect(events.handleMaterialEvent).not.toHaveBeenCalled();
  });

  // #8887: without this arm a RENDER_ERROR falls through to "Unknown engine
  // event" and the editor shows nothing while the viewport is frozen.
  it('routes RENDER_ERROR to the render-error handler', () => {
    renderHook(() => useEngineEvents({ wasmModule }));
    const callback = wasmModule.set_event_callback.mock.calls[0][0];
    const payload = { errorClass: 'deviceLost', outcome: 'stopped', detail: '', occurrence: 1 };

    vi.mocked(events.handleRenderErrorEvent).mockReturnValueOnce(true);
    callback({ type: 'RENDER_ERROR', payload });

    expect(events.handleRenderErrorEvent).toHaveBeenCalledWith(
      'RENDER_ERROR',
      payload,
      useEditorStore.setState,
      useEditorStore.getState,
    );
    expect(console.warn).not.toHaveBeenCalledWith('Unknown engine event:', 'RENDER_ERROR');
  });

  /**
   * #10375. The engine's Play loop emits ONLY `PLAY_TICK_DELTA`
   * (`emit_play_tick_system`, engine/src/bridge/scripts.rs); the full-frame
   * `PLAY_TICK` emitter has no caller. Before `gameEvents` grew its arm, every
   * Play frame fell through to the "Unknown engine event" warning below — CI
   * run 37546070304's trace shows 40+ of them after "Entered Play mode" — and
   * a script's `onUpdate` never ran in the editor. `handleGameEvent` is the
   * REAL module in this file (see the `../events` mock) so these assert that
   * the frame reaches `firePlayTick`, not that a mock was called.
   */
  describe('PLAY_TICK_DELTA', () => {
    const inputState = { pressed: {}, justPressed: {}, justReleased: {}, axes: {} };
    const cube = { position: [0, 1, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
    const frame = (changedEntities: Record<string, unknown>) => ({
      type: 'PLAY_TICK_DELTA',
      payload: { changedEntities, changedEntityInfos: {}, removedEntityIds: [], inputState },
    });
    const lastTick = () =>
      vi.mocked(firePlayTick).mock.calls.at(-1)?.[0] as { entities: Record<string, unknown> } | undefined;

    beforeEach(() => {
      events.resetPlayTickSnapshot();
      // The hub reads engineMode only for THROTTLED_EVENTS. Answering 'play'
      // arms the throttle, so a future entry for this event would drop frames
      // in the every-frame test below instead of passing by accident.
      vi.mocked(useEditorStore.getState).mockReturnValue({ engineMode: 'play' } as never);
    });

    afterEach(() => {
      vi.mocked(useEditorStore.getState).mockReset();
    });

    it('reaches firePlayTick as a full frame and is not reported as an unknown event', () => {
      renderHook(() => useEngineEvents({ wasmModule }));
      const callback = wasmModule.set_event_callback.mock.calls[0][0];

      callback(frame({ cube }));

      expect(firePlayTick).toHaveBeenCalledWith({ entities: { cube }, entityInfos: {}, inputState });
      expect(console.warn).not.toHaveBeenCalledWith('Unknown engine event:', 'PLAY_TICK_DELTA');
    });

    it('delivers every frame, because the script runner needs each one', () => {
      // THROTTLED_EVENTS drops past the 10fps budget rather than delaying, so
      // three back-to-back frames must all arrive.
      renderHook(() => useEngineEvents({ wasmModule }));
      const callback = wasmModule.set_event_callback.mock.calls[0][0];

      callback(frame({ cube }));
      callback(frame({}));
      callback(frame({}));

      expect(firePlayTick).toHaveBeenCalledTimes(3);
    });

    it.each(['edit', 'paused'])(
      'forgets the snapshot when the engine leaves Play for %s, so a stale entity cannot ride into the next run',
      (mode) => {
        // The engine clears its own delta cache on every frame it is not in
        // Play, so the first frame after the next Play (or resume) is a full
        // one. The hub's snapshot has to go at the same moment, or an entity
        // from the previous run survives until the engine happens to mention
        // it again.
        renderHook(() => useEngineEvents({ wasmModule }));
        const callback = wasmModule.set_event_callback.mock.calls[0][0];

        callback(frame({ cube }));
        callback({ type: 'ENGINE_MODE_CHANGED', payload: { mode } });
        callback(frame({ other: cube }));

        expect(lastTick()?.entities).toEqual({ other: cube });
      },
    );

    it('starts a callback registered against a fresh engine from no frame', () => {
      // The engine's delta cache is fresh after `init_engine`, and a recovery
      // (`recoverEngine`) re-initialises WITHOUT a mode event, so a snapshot
      // left from before the crash would have the new run's full first frame
      // merged onto it and never lose an entity that no longer exists (Sentry
      // review on #10390). `resetEngine` forgets it too (useEngine.test.ts);
      // this is the hub's own guard for the moment it registers a callback.
      const { rerender } = renderHook(
        ({ module }: { module: typeof wasmModule }) => useEngineEvents({ wasmModule: module }),
        { initialProps: { module: wasmModule } },
      );
      const first = wasmModule.set_event_callback.mock.calls[0][0];
      first(frame({ cube }));

      const fresh = { set_event_callback: vi.fn(), handle_command: vi.fn(), handle_command_batch: vi.fn() };
      rerender({ module: fresh });
      const second = fresh.set_event_callback.mock.calls[0][0];
      second(frame({ other: cube }));

      expect(lastTick()?.entities).toEqual({ other: cube });
    });
  });

  it('warns on unknown engine event', () => {
    renderHook(() => useEngineEvents({ wasmModule }));
    const callback = wasmModule.set_event_callback.mock.calls[0][0];

    callback({ type: 'unknown_event', payload: {} });

    // All handlers return false by default in our mock
    expect(events.handleTransformEvent).toHaveBeenCalled();
    expect(events.handleEditModeEvent).toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith('Unknown engine event:', 'unknown_event');
  });

  it('registers batch command dispatcher on mount', () => {
    renderHook(() => useEngineEvents({ wasmModule }));
    expect(setCommandBatchDispatcher).toHaveBeenCalled();

    const batchDispatcher = vi.mocked(setCommandBatchDispatcher).mock.calls[0][0]!;
    wasmModule.handle_command_batch.mockReturnValue([
      { success: true },
      { success: true },
    ]);
    const result = batchDispatcher([
      { command: 'spawn_entity', payload: { entityType: 'cube' } },
      { command: 'update_transform', payload: { position: [0, 1, 0] } },
    ]);
    expect(wasmModule.handle_command_batch).toHaveBeenCalledWith([
      { command: 'spawn_entity', payload: { entityType: 'cube' } },
      { command: 'update_transform', payload: { position: [0, 1, 0] } },
    ]);
    expect(result).toEqual({ success: true, results: [{ success: true }, { success: true }] });
  });

  it('registers undefined batch dispatcher when handle_command_batch is absent', () => {
    delete wasmModule.handle_command_batch;
    renderHook(() => useEngineEvents({ wasmModule }));

    const batchDispatcher = vi.mocked(setCommandBatchDispatcher).mock.calls[0][0];
    expect(batchDispatcher).toBeUndefined();
  });

  it('batch dispatcher rejects oversized batches (>256)', () => {
    renderHook(() => useEngineEvents({ wasmModule }));

    const batchDispatcher = vi.mocked(setCommandBatchDispatcher).mock.calls[0][0]!;
    const oversized = Array.from({ length: 257 }, (_, i) => ({ command: `cmd_${i}` }));
    const result = batchDispatcher(oversized);
    expect(result).toEqual({ success: false, results: [] });
    expect(wasmModule.handle_command_batch).not.toHaveBeenCalled();
  });

  it('batch dispatcher catches errors and returns failure', () => {
    wasmModule.handle_command_batch.mockImplementation(() => { throw new Error('WASM batch crash'); });
    renderHook(() => useEngineEvents({ wasmModule }));

    const batchDispatcher = vi.mocked(setCommandBatchDispatcher).mock.calls[0][0]!;
    const result = batchDispatcher([{ command: 'crash' }]);
    // `threw` separates this from the oversized refusal above, which has the
    // same empty `results` and was never sent to the engine at all.
    expect(result).toEqual({ success: false, results: [], threw: true });
    expect(console.error).toHaveBeenCalledWith('Error dispatching command batch:', expect.any(Error));
  });

  it('does nothing if wasmModule is null', () => {
    renderHook(() => useEngineEvents({ wasmModule: null }));
    expect(setCommandDispatcher).not.toHaveBeenCalled();
  });
});
