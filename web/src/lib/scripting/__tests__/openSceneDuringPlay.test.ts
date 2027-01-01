/**
 * @vitest-environment jsdom
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCommandDispatcher, setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import type { ScriptData } from '@/stores/slices/types';
import { useScriptRunner } from '../useScriptRunner';
import { compoundHandlers } from '@/lib/chat/handlers/compoundHandlers';
import { PLAY_SCENE_LOAD_TIMEOUT_MS } from '@/lib/config/timeouts';

const worker = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null, onerror: null };
vi.mock('@/lib/scripting/scriptWorkerLoader', () => ({ newScriptWorker: () => worker, loadScriptWorker: () => null }));

const NEW_SCENE = JSON.stringify({ formatVersion: 1, metadata: { name: 'Cave' }, sceneName: 'Cave', entities: [] });

// The scripts of the old scene went on in the new one, and those of the new one never started (#10642).
describe('a scene opened during Play', () => {
  const before = useEditorStore.getState();
  const dispatcherBefore = getCommandDispatcher();
  const sent: string[] = [];
  let accepts = true;

  beforeEach(() => {
    vi.clearAllMocks();
    sent.length = 0;
    accepts = true;
    setCommandDispatcher((command) => {
      sent.push(command);
      return { success: accepts || command !== 'load_scene' };
    });
    const script: ScriptData = { source: 'function onUpdate() {}', enabled: true };
    useEditorStore.setState({ engineMode: 'edit', allScripts: { player: script } });
    renderHook(() => useScriptRunner({ wasmModule: { handle_command: vi.fn() } }));
  });
  afterEach(() => {
    cleanup();
    useEditorStore.setState(before, true);
    if (dispatcherBefore) setCommandDispatcher(dispatcherBefore);
  });

  it.each(['play', 'paused'] as const)('ends the game in mode %s, before the old scripts can reach it', (mode) => {
    act(() => useEditorStore.setState({ engineMode: 'play' }));
    act(() => useEditorStore.setState({ engineMode: mode }));
    expect(worker.terminate).not.toHaveBeenCalled();

    let endedAtOnce = false;
    act(() => {
      expect(useEditorStore.getState().loadScene(NEW_SCENE)).toBe(true);
      endedAtOnce = worker.terminate.mock.calls.length === 1;
    });
    expect(endedAtOnce).toBe(true);
    expect(sent.filter((command) => command === 'load_scene' || command === 'stop')).toEqual(['load_scene', 'stop']);
  });

  it('does the same for a new scene', () => {
    act(() => useEditorStore.setState({ engineMode: 'play' }));
    act(() => { useEditorStore.getState().newScene(); });
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(sent).toContain('stop');
  });

  it.each(['play', 'paused'] as const)('waits to author the assistant replacement in %s until load and Edit are confirmed', async (mode) => {
    const spawnEntity = vi.fn(() => 'table-1');
    const updateAmbientLight = vi.fn();
    act(() => useEditorStore.setState({ engineMode: 'play', spawnEntity, updateAmbientLight }));
    act(() => useEditorStore.setState({ engineMode: mode }));
    const loadsBefore = useEditorStore.getState().sceneLoadCount;
    let pending!: ReturnType<typeof compoundHandlers.create_scene_from_description>;
    act(() => {
      pending = compoundHandlers.create_scene_from_description({
        clearExisting: true,
        entities: [{ type: 'cube', name: 'Table' }],
        environment: { ambientBrightness: 0.5 },
      }, { store: useEditorStore.getState(), dispatchCommand: vi.fn() });
    });
    expect(sent.filter((command) => command === 'new_scene' || command === 'stop')).toEqual(['new_scene', 'stop']);
    expect(spawnEntity).not.toHaveBeenCalled();
    expect(updateAmbientLight).not.toHaveBeenCalled();
    // The two confirmations may arrive in either order.
    if (mode === 'play') {
      await act(async () => { useEditorStore.setState({ sceneLoadCount: loadsBefore + 1 }); });
      expect(spawnEntity).not.toHaveBeenCalled();
      expect(updateAmbientLight).not.toHaveBeenCalled();
      act(() => useEditorStore.setState({ engineMode: 'edit' }));
    } else {
      await act(async () => { useEditorStore.setState({ engineMode: 'edit' }); });
      expect(spawnEntity).not.toHaveBeenCalled();
      expect(updateAmbientLight).not.toHaveBeenCalled();
      act(() => useEditorStore.setState({ sceneLoadCount: loadsBefore + 1 }));
    }
    expect((await pending).success).toBe(true);
    expect(spawnEntity).toHaveBeenCalledWith('cube', 'Table');
    expect(updateAmbientLight).toHaveBeenCalledWith({ brightness: 0.5 });
  });

  it.each(['play', 'paused'] as const)('refuses assistant replacement while a %s editor tab is hidden before clearing anything', async (mode) => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const spawnEntity = vi.fn(() => 'table-1');
    const updateAmbientLight = vi.fn();
    try {
      act(() => useEditorStore.setState({ engineMode: 'play', spawnEntity, updateAmbientLight }));
      act(() => useEditorStore.setState({ engineMode: mode }));
      vi.useFakeTimers();
      const pending = compoundHandlers.create_scene_from_description({
        clearExisting: true, entities: [{ type: 'cube', name: 'Table' }],
        environment: { ambientBrightness: 0.5 },
      }, { store: useEditorStore.getState(), dispatchCommand: vi.fn() });
      await act(async () => { await vi.advanceTimersByTimeAsync(PLAY_SCENE_LOAD_TIMEOUT_MS); });
      const result = await pending;
      expect(result.success).toBe(false);
      expect(result.error).toContain('visible');
      expect(sent).not.toContain('new_scene');
      expect(sent).not.toContain('stop');
      expect(spawnEntity).not.toHaveBeenCalled();
      expect(updateAmbientLight).not.toHaveBeenCalled();
      expect(useEditorStore.getState().engineMode).toBe(mode);
    } finally {
      hidden.mockRestore();
      vi.useRealTimers();
    }
  });

  it('keeps accepted replacement pending while hidden, then authors only after both confirmations', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const spawnEntity = vi.fn(() => 'table-1');
    const updateAmbientLight = vi.fn();
    vi.useFakeTimers();
    try {
      act(() => useEditorStore.setState({ engineMode: 'play', spawnEntity, updateAmbientLight }));
      const loadsBefore = useEditorStore.getState().sceneLoadCount;
      let pending!: ReturnType<typeof compoundHandlers.create_scene_from_description>;
      let finished = false;
      act(() => {
        pending = compoundHandlers.create_scene_from_description({
          clearExisting: true, entities: [{ type: 'cube', name: 'Table' }],
          environment: { ambientBrightness: 0.5 },
        }, { store: useEditorStore.getState(), dispatchCommand: vi.fn() });
        void pending.then(() => { finished = true; });
        hidden.mockReturnValue(true);
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(sent).toContain('new_scene');
      await act(async () => { await vi.advanceTimersByTimeAsync(2 * PLAY_SCENE_LOAD_TIMEOUT_MS); });
      expect(finished).toBe(false);
      expect(spawnEntity).not.toHaveBeenCalled();
      expect(updateAmbientLight).not.toHaveBeenCalled();
      await act(async () => {
        hidden.mockReturnValue(false);
        document.dispatchEvent(new Event('visibilitychange'));
        useEditorStore.setState({ engineMode: 'edit' });
      });
      expect(finished).toBe(false);
      expect(spawnEntity).not.toHaveBeenCalled();
      act(() => useEditorStore.setState({ sceneLoadCount: loadsBefore + 1 }));
      expect((await pending).success).toBe(true);
      expect(spawnEntity).toHaveBeenCalledOnce();
      expect(updateAmbientLight).toHaveBeenCalledOnce();
    } finally {
      hidden.mockRestore();
      vi.useRealTimers();
    }
  });

  it('times out after returning to the visible editor without confirmation', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const spawnEntity = vi.fn(() => 'table-1');
    vi.useFakeTimers();
    try {
      act(() => useEditorStore.setState({ engineMode: 'play', spawnEntity }));
      let pending!: ReturnType<typeof compoundHandlers.create_scene_from_description>;
      let finished = false;
      act(() => {
        pending = compoundHandlers.create_scene_from_description({
          clearExisting: true, entities: [{ type: 'cube', name: 'Table' }],
        }, { store: useEditorStore.getState(), dispatchCommand: vi.fn() });
        void pending.then(() => { finished = true; });
        hidden.mockReturnValue(true);
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(2 * PLAY_SCENE_LOAD_TIMEOUT_MS); });
      expect(finished).toBe(false);
      act(() => {
        hidden.mockReturnValue(false);
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(PLAY_SCENE_LOAD_TIMEOUT_MS); });
      expect((await pending).success).toBe(false);
      expect(spawnEntity).not.toHaveBeenCalled();
    } finally {
      hidden.mockRestore();
      vi.useRealTimers();
    }
  });

  it('does not author onto a scene that supersedes the accepted assistant replacement', async () => {
    const spawnEntity = vi.fn(() => 'table-1');
    act(() => useEditorStore.setState({ engineMode: 'play', spawnEntity }));
    const loadsBefore = useEditorStore.getState().sceneLoadCount;
    let pending!: ReturnType<typeof compoundHandlers.create_scene_from_description>;
    act(() => {
      pending = compoundHandlers.create_scene_from_description({
        clearExisting: true, entities: [{ type: 'cube', name: 'Table' }],
      }, { store: useEditorStore.getState(), dispatchCommand: vi.fn() });
      useEditorStore.setState((state) => ({ sceneOperationRevision: state.sceneOperationRevision + 1 }));
      useEditorStore.setState({ engineMode: 'edit', sceneLoadCount: loadsBefore + 1 });
    });
    expect((await pending).success).toBe(false);
    expect(spawnEntity).not.toHaveBeenCalled();
  });

  it('fails without placing objects when the engine never confirms Edit', async () => {
    const spawnEntity = vi.fn(() => 'table-1');
    act(() => useEditorStore.setState({ engineMode: 'play', spawnEntity }));
    const loadsBefore = useEditorStore.getState().sceneLoadCount;
    vi.useFakeTimers();
    try {
      let pending!: ReturnType<typeof compoundHandlers.create_scene_from_description>;
      act(() => {
        pending = compoundHandlers.create_scene_from_description({
          clearExisting: true, entities: [{ type: 'cube', name: 'Table' }],
        }, { store: useEditorStore.getState(), dispatchCommand: vi.fn() });
        useEditorStore.setState({ sceneLoadCount: loadsBefore + 1 });
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(PLAY_SCENE_LOAD_TIMEOUT_MS); });
      expect((await pending).success).toBe(false);
      expect(spawnEntity).not.toHaveBeenCalled();
      act(() => useEditorStore.setState({ engineMode: 'edit' }));
      expect(spawnEntity).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('goes on with the game when the engine refuses the scene', () => {
    accepts = false;
    act(() => useEditorStore.setState({ engineMode: 'play' }));
    act(() => { useEditorStore.getState().loadScene(NEW_SCENE); });
    expect(worker.terminate).not.toHaveBeenCalled();
    expect(sent).not.toContain('stop');
  });

  it('stops nothing in Edit mode', () => {
    act(() => { useEditorStore.getState().loadScene(NEW_SCENE); });
    expect(sent).not.toContain('stop');
  });
});
