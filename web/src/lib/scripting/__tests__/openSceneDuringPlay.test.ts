/**
 * @vitest-environment jsdom
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCommandDispatcher, setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import type { ScriptData } from '@/stores/slices/types';
import { useScriptRunner } from '../useScriptRunner';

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
