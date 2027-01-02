/**
 * The engine answers every command with a CommandResponse, and 33 commands
 * reject by design. Until PF-1098 that answer was discarded at the first hop,
 * so a rejected command was indistinguishable from a successful one at every
 * one of the ~40 single-dispatch call sites. `setCommandDispatcher`'s tracked
 * wrapper is the single point they all pass through, so the detection lives
 * there rather than in each caller.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/monitoring/sentry-client', () => ({
  addBreadcrumb: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  setTag: vi.fn(),
  withScope: vi.fn(),
  startSpan: vi.fn((_opts: unknown, cb: () => unknown) => cb()),
  initSentryClient: vi.fn(),
}));

vi.mock('@/lib/analytics/events', () => ({
  trackCommandDispatched: vi.fn(),
}));

vi.mock('@/lib/toast', () => ({
  showError: vi.fn(),
}));

async function loadStore() {
  vi.resetModules();
  const store = await import('../editorStore');
  const sentry = await import('@/lib/monitoring/sentry-client');
  const notifications = await import('@/lib/toast');
  return { store, sentry, notifications };
}

describe('engine command rejection reporting', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reports a rejected command, naming the command and the engine error', async () => {
    const { store, sentry } = await loadStore();
    store.setCommandDispatcher(() => ({ success: false, error: 'Not yet implemented: switch_scene' }));

    store.getCommandDispatcher()?.('switch_scene', { id: 'a' });

    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('switch_scene'),
    );
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('Not yet implemented: switch_scene'),
    );
    expect(sentry.captureException).toHaveBeenCalledTimes(1);
    const [err, context] = vi.mocked(sentry.captureException).mock.calls[0];
    expect((err as Error).message).toContain('switch_scene');
    // Whole-object, not a subset: what this context carries is the thing under
    // test, and a subset assertion is blind to a field invented alongside it.
    expect(context).toEqual({
      command: 'switch_scene',
      engineError: 'Not yet implemented: switch_scene',
    });
  });

  it('says so explicitly when the engine rejects without an error message', async () => {
    const { store, sentry } = await loadStore();
    store.setCommandDispatcher(() => ({ success: false }));

    store.getCommandDispatcher()?.('spawn_entity', {});

    const [, context] = vi.mocked(sentry.captureException).mock.calls[0];
    expect((context as Record<string, unknown>).engineError).toBe('no error message');
  });

  it('does not report a successful command', async () => {
    const { store, sentry } = await loadStore();
    store.setCommandDispatcher(() => ({ success: true }));

    store.getCommandDispatcher()?.('spawn_entity', {});

    expect(console.error).not.toHaveBeenCalled();
    expect(sentry.captureException).not.toHaveBeenCalled();
  });

  it('does not report when the dispatcher returns nothing', async () => {
    // A dispatcher predating PF-1098 (and every test double) returns undefined.
    // Absence of a response is not evidence of rejection — only an explicit
    // `success: false` is, or the gate would fire on every mocked dispatch.
    const { store, sentry } = await loadStore();
    store.setCommandDispatcher(() => undefined);

    store.getCommandDispatcher()?.('spawn_entity', {});

    expect(console.error).not.toHaveBeenCalled();
    expect(sentry.captureException).not.toHaveBeenCalled();
  });

  it('returns the engine response to the caller', async () => {
    const { store } = await loadStore();
    const response = { success: false, error: 'Not yet implemented: create_scene' };
    store.setCommandDispatcher(() => response);

    expect(store.getCommandDispatcher()?.('create_scene', {})).toEqual(response);
  });

  it('reports a repeated rejection to the console every time but to Sentry once', async () => {
    // A rejection inside a per-frame dispatch would otherwise flood the issue
    // stream; the console signal stays unthrottled so local debugging is honest.
    const { store, sentry } = await loadStore();
    store.setCommandDispatcher(() => ({ success: false, error: 'nope' }));

    const dispatch = store.getCommandDispatcher();
    dispatch?.('save_scene', {});
    dispatch?.('save_scene', {});
    dispatch?.('save_scene', {});

    expect(console.error).toHaveBeenCalledTimes(3);
    expect(sentry.captureException).toHaveBeenCalledTimes(1);
  });

  it('shows one product-language error without exposing engine internals', async () => {
    const { store, notifications } = await loadStore();
    store.setCommandDispatcher(() => ({
      success: false,
      error: 'Not yet implemented: save_scene (internal detail)',
    }));

    const dispatch = store.getCommandDispatcher();
    dispatch?.('save_scene', {});
    dispatch?.('save_scene', {});

    expect(notifications.showError).toHaveBeenCalledTimes(1);
    expect(notifications.showError).toHaveBeenCalledWith(
      "Couldn't save the scene. The engine rejected the change.",
    );
    const message = vi.mocked(notifications.showError).mock.calls[0][0];
    expect(message).not.toContain('save_scene');
    expect(message).not.toContain('Not yet implemented');
  });

  // #10202 review, m4: a `threw: true` answer is the dispatcher reporting a
  // CAUGHT throw, not a refusal (the engine may already have acted), so the
  // generic toast must not say "rejected the change". The console line and
  // the Sentry report are unchanged: they carry the raw engine text either way.
  it('says the engine ran into an error, not that it rejected the change, for a threw: true answer', async () => {
    const { store, notifications, sentry } = await loadStore();
    store.setCommandDispatcher(() => ({ success: false, error: 'JsValue("serialize failed")', threw: true }));

    store.getCommandDispatcher()?.('spawn_entity', { type: 'cube' });

    expect(notifications.showError).toHaveBeenCalledExactlyOnceWith(
      "Couldn't add the entity. The engine ran into an error.",
    );
    expect(notifications.showError).not.toHaveBeenCalledWith(expect.stringContaining('rejected'));
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('JsValue("serialize failed")'));
    expect(sentry.captureException).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sentry.captureException).mock.calls[0][1]).toEqual({
      command: 'spawn_entity',
      engineError: 'JsValue("serialize failed")',
    });
  });

  // #10202 review, round 2: for the two scene-replacing commands a `threw`
  // answer is re-raised by `sceneSlice.dispatchSceneCommand`, so the slice
  // sets the save lockout (the notice shows it) and the caller shows the one
  // reload sentence. A generic toast here as well put TWO notices on screen
  // for one failure. It is withheld — the console line and the Sentry report,
  // the record of the event, still fire. `sceneLoadThrowLockout.test.ts`
  // pins the other half on the real store: exactly one toast, the caller's.
  it.each(['load_scene', 'new_scene'])(
    'shows no generic toast for a threw: true answer to %s, which the scene slice reports itself',
    async (command) => {
      const { store, notifications, sentry } = await loadStore();
      store.setCommandDispatcher(() => ({ success: false, error: 'JsValue("serialize failed")', threw: true }));

      store.getCommandDispatcher()?.(command, {});

      expect(notifications.showError).not.toHaveBeenCalled();
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining('JsValue("serialize failed")'));
      expect(sentry.captureException).toHaveBeenCalledTimes(1);
      expect(vi.mocked(sentry.captureException).mock.calls[0][1]).toEqual({
        command,
        engineError: 'JsValue("serialize failed")',
      });
    },
  );

  it('still notifies when the raw scene import alias reports an uncertain outcome', async () => {
    const { store, notifications, sentry } = await loadStore();
    store.setCommandDispatcher(() => ({ success: false, error: 'serialize failed', threw: true }));
    store.getCommandDispatcher()?.('import_scene_json', { json: '{}' });
    expect(notifications.showError).toHaveBeenCalledExactlyOnceWith(
      "Couldn't load the scene. The engine ran into an error.",
    );
    expect(sentry.captureException).toHaveBeenCalledTimes(1);
  });

  it('control: a clean refusal of the same command still says the engine rejected the change', async () => {
    const { store, notifications } = await loadStore();
    store.setCommandDispatcher(() => ({ success: false, error: 'Scene JSON too large' }));

    store.getCommandDispatcher()?.('load_scene', { json: '{}' });

    expect(notifications.showError).toHaveBeenCalledExactlyOnceWith(
      "Couldn't load the scene. The engine rejected the change.",
    );
  });

  it('uses safe generic wording for an unmapped internal command', async () => {
    const { store, notifications } = await loadStore();
    store.setCommandDispatcher(() => ({ success: false, error: 'secret diagnostic' }));

    store.getCommandDispatcher()?.('internal_future_command', {});

    expect(notifications.showError).toHaveBeenCalledWith(
      "Couldn't complete that action. The engine rejected the change.",
    );
  });

  it('allows the same rejection notification again after a scene load', async () => {
    const { store, notifications } = await loadStore();
    store.setCommandDispatcher((command) =>
      command === 'save_scene' ? { success: false, error: 'nope' } : { success: true },
    );

    const dispatch = store.getCommandDispatcher();
    dispatch?.('save_scene', {});
    dispatch?.('save_scene', {});
    dispatch?.('load_scene', { json: '{}' });
    dispatch?.('save_scene', {});

    expect(notifications.showError).toHaveBeenCalledTimes(2);
  });

  it('reports each distinct rejected command to Sentry', async () => {
    const { store, sentry } = await loadStore();
    store.setCommandDispatcher((command) => ({ success: false, error: `no ${command}` }));

    const dispatch = store.getCommandDispatcher();
    dispatch?.('save_scene', {});
    dispatch?.('delete_scene', {});

    expect(sentry.captureException).toHaveBeenCalledTimes(2);
  });

  it('still dispatches and still returns when reporting throws', async () => {
    const { store, sentry } = await loadStore();
    vi.mocked(sentry.captureException).mockImplementation(() => {
      throw new Error('Sentry is down');
    });
    const dispatcher = vi.fn(() => ({ success: false, error: 'nope' }));
    store.setCommandDispatcher(dispatcher);

    expect(() => store.getCommandDispatcher()?.('save_scene', {})).not.toThrow();
    expect(dispatcher).toHaveBeenCalledWith('save_scene', {});
  });

  it('records a rejected command in the crash-diagnostics ring', async () => {
    const { store } = await loadStore();
    store.setCommandDispatcher(() => ({ success: false, error: 'nope' }));

    store.getCommandDispatcher()?.('save_scene', {});

    expect(store.getRecentCommands()).toContain('save_scene');
  });
});

/**
 * The same wrapper is where an oversized payload has to be stopped. The engine
 * bounds depth and node count too, but on the wasm path its guard runs after
 * `serde_wasm_bindgen` has already walked the value recursively to build it —
 * and overflowing that walk is an unrecoverable trap, not an error (PF-1149).
 */
describe('oversized command payloads are refused before reaching the engine', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Built iteratively — a recursive helper would overflow building the input. */
  function nested(levels: number): unknown {
    let value: unknown = 1;
    for (let i = 0; i < levels; i += 1) value = { a: value };
    return value;
  }

  it('never calls the dispatcher with a payload deep enough to trap the engine', async () => {
    const { store } = await loadStore();
    const dispatcher = vi.fn(() => ({ success: true }));
    store.setCommandDispatcher(dispatcher);

    const response = store.getCommandDispatcher()?.('update_physics', nested(10_000));

    expect(dispatcher).not.toHaveBeenCalled();
    // The whole response, not a subset: `toMatchObject` would pass just as
    // happily on a shape carrying fields the callers never expect.
    expect(response).toEqual({
      success: false,
      error: expect.stringContaining('nested too deeply'),
    });
  });

  it('reports the refusal so it is not a silent no-op', async () => {
    const { store, sentry } = await loadStore();
    store.setCommandDispatcher(() => ({ success: true }));

    store.getCommandDispatcher()?.('update_physics', nested(10_000));

    expect(sentry.captureException).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('update_physics'));
  });

  it('still dispatches a normal payload', async () => {
    const { store } = await loadStore();
    const dispatcher = vi.fn(() => ({ success: true }));
    store.setCommandDispatcher(dispatcher);

    store.getCommandDispatcher()?.('update_physics', { entityId: 'e1', mass: 2 });

    expect(dispatcher).toHaveBeenCalledWith('update_physics', { entityId: 'e1', mass: 2 });
  });

  it('refuses an oversized batch and answers one result per command', async () => {
    const { store } = await loadStore();
    const dispatcher = vi.fn(() => ({ success: true, results: [] }));
    store.setCommandBatchDispatcher(dispatcher);

    const result = store.getCommandBatchDispatcher()?.([
      { command: 'update_transform', payload: nested(10_000) },
      { command: 'play' },
    ]);

    expect(dispatcher).not.toHaveBeenCalled();
    expect(result?.success).toBe(false);
    // Callers index into this array by command position, so a short one would
    // read as a success for the commands that fell off the end. Asserted whole:
    // `.every(r => !r.success)` collapses every entry to one boolean and never
    // looks at `error`, so it passes on a result carrying no reason at all.
    expect(result?.results).toEqual([
      { success: false, error: expect.stringContaining('nested too deeply') },
      { success: false, error: expect.stringContaining('nested too deeply') },
    ]);
  });

  it('reports a refused batch once, not once per command', async () => {
    // Reporting per command would print a line per entry for a single event —
    // and, worse, would enter every command in the batch into the
    // session-scoped Sentry dedup set, so a later genuine rejection of any of
    // them would never be reported at all.
    const { store, sentry } = await loadStore();
    store.setCommandBatchDispatcher(() => ({ success: true, results: [] }));

    store.getCommandBatchDispatcher()?.([
      { command: 'update_transform', payload: nested(10_000) },
      { command: 'update_material' },
      { command: 'play' },
    ]);

    expect(console.error).toHaveBeenCalledTimes(1);
    expect(sentry.captureException).toHaveBeenCalledTimes(1);

    // And the commands in it stay eligible for their own report later.
    store.setCommandDispatcher(() => ({ success: false, error: 'nope' }));
    store.getCommandDispatcher()?.('update_transform', {});
    expect(sentry.captureException).toHaveBeenCalledTimes(2);
  });

  it('still dispatches a normal batch', async () => {
    const { store } = await loadStore();
    const dispatcher = vi.fn(() => ({ success: true, results: [] }));
    store.setCommandBatchDispatcher(dispatcher);

    const commands = [{ command: 'play' }];
    store.getCommandBatchDispatcher()?.(commands);

    expect(dispatcher).toHaveBeenCalledWith(commands);
  });
});
