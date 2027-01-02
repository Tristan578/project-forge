// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { createElement, StrictMode, type PropsWithChildren } from 'react';
vi.mock('@/lib/audio/entityAudioGraph', () => ({
  releaseEntityAudio: vi.fn(), resetEntityAudioGraphForScene: vi.fn(),
}));
vi.mock('@/lib/scripting/useScriptRunner', () => ({ getScriptGameEventCallback: () => undefined }));
vi.mock('@/lib/toast', () => ({
  showError: vi.fn(), showPersistentError: vi.fn(), dismissToast: vi.fn(), showSuccess: vi.fn(), showInfo: vi.fn(),
}));
import { getCommandBatchDispatcher, getCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { cancelDeferredSceneLoad, hasDeferredSceneLoad, setSceneDispatcher } from '@/stores/slices/sceneSlice';
import { useEngineEvents } from '@/hooks/useEngineEvents';
import { resetEngine } from '@/hooks/useEngine';
import * as engineLifecycle from '@/hooks/useEngine';
import { sceneFixture } from '@/lib/scenes/__tests__/sceneFixture';

const get = useEditorStore.getState;
const open = (projectId: string) => {
  get().setProjectId(projectId);
  return get().loadScene(JSON.stringify(sceneFixture('Untitled')), { deferUntilEngineAttaches: true, projectSet: 'own' });
};
const confirmed = () => get().confirmedGenerationProjectRevision;
const pending = () => get().pendingGenerationProjectRevision;
const attach = (strict = false) => {
  let callback: ((event: unknown) => void) | undefined;
  let answer: 'accept' | 'reject' | 'throw' = 'accept';
  const commands: Array<{ command: string; requestId?: string }> = [];
  const engine = {
    set_event_callback: (cb: (event: unknown) => void) => { callback = cb; },
    handle_command_batch: () => [{ success: true }],
    handle_command: (command: string, payload: unknown) => {
      if (command === 'load_scene' || command === 'new_scene') {
        const { requestId } = payload as { requestId?: string };
        commands.push({ command, ...(requestId === undefined ? {} : { requestId }) });
        if (answer === 'throw') throw new Error('engine threw');
        if (answer === 'reject') return { success: false, error: 'engine refused' };
      }
      return { success: true };
    },
  };
  const mounted = renderHook(({ wasmModule }) => useEngineEvents({ wasmModule }), {
    initialProps: { wasmModule: engine },
    ...(strict && { wrapper: ({ children }: PropsWithChildren) => createElement(StrictMode, null, children) }),
  });
  const event = (type: string, payload: unknown) => act(() => callback!({ type, payload }));
  return {
    mounted, commands, event, currentCallback: () => callback!, setAnswer: (value: typeof answer) => { answer = value; },
    loaded: (requestId?: string) => event('SCENE_LOADED', { name: 'Untitled', requestId }),
    graph: () => event('SCENE_GRAPH_UPDATE', { nodes: {}, rootIds: [] }),
    lastRequest: () => {
      const id = commands.at(-1)?.requestId;
      expect(typeof id).toBe('string');
      return id!;
    },
  };
};

describe('named project scene confirmation', () => {
  beforeEach(() => { localStorage.clear(); sessionStorage.clear(); setSceneDispatcher(null); get().setProjectId(null); useEditorStore.setState({ sceneLoadError: null, autoSaveEnabled: false }); });
  afterEach(() => { setSceneDispatcher(null); get().setProjectId(null); });

  it('confirms only an accepted New Scene recovery with its matching load event and graph', () => {
    const engine = attach();
    engine.setAnswer('reject');
    expect(open('project-a')).toBe(false);
    expect(get().sceneLoadError).not.toBeNull();
    const rejected = engine.lastRequest();
    expect(confirmed()).toBeNull();
    engine.setAnswer('accept');
    expect(get().newScene()).toBe(true);
    expect(get().sceneLoadError).toBeNull();
    const recovery = engine.lastRequest();
    expect(recovery).not.toBe(rejected);
    expect(pending()).toBe(get().projectRevision);
    engine.loaded(rejected);
    engine.graph();
    expect(confirmed()).toBeNull();
    engine.loaded(recovery);
    expect(confirmed()).toBeNull();
    engine.graph();
    expect(confirmed()).toBe(get().projectRevision);
  });

  it('does not confirm rejected or thrown recovery, even if its event arrives', () => {
    const engine = attach();
    engine.setAnswer('reject');
    expect(open('project-a')).toBe(false);
    expect(get().newScene()).toBe(false);
    const rejected = engine.lastRequest();
    engine.loaded(rejected); engine.graph();
    expect(confirmed()).toBeNull();
    engine.setAnswer('throw');
    expect(() => get().newScene()).toThrow('engine threw');
    const thrown = engine.lastRequest();
    engine.loaded(thrown); engine.graph();
    expect(confirmed()).toBeNull();
  });

  it('keeps stale project events, missing IDs, and a later outgoing event closed', () => {
    const engine = attach();
    expect(open('project-a')).toBe(true);
    const a = engine.lastRequest();
    expect(open('project-b')).toBe(true);
    const b = engine.lastRequest();
    engine.loaded(a); engine.graph();
    expect(confirmed()).toBeNull();
    engine.loaded(); engine.graph();
    expect(confirmed()).toBeNull();
    engine.loaded(b);
    engine.loaded(a);
    engine.graph();
    expect(confirmed()).toBeNull();
    engine.loaded(b); engine.graph();
    expect(confirmed()).toBeNull();
    expect(get().newScene()).toBe(true);
    const recovered = engine.lastRequest();
    engine.loaded(recovered); engine.graph();
    expect(confirmed()).toBe(get().projectRevision);
    engine.loaded(a); engine.graph();
    expect(confirmed()).toBeNull();
  });

  it('closes confirmation on detach and cannot confirm a retired pending receipt', () => {
    const engine = attach();
    expect(open('project-a')).toBe(true);
    const a = engine.lastRequest();
    engine.loaded(a);
    setSceneDispatcher(null);
    engine.graph();
    expect(confirmed()).toBeNull();
    expect(pending()).toBeNull();
    expect(get().isEngineAttached()).toBe(false);
  });

  it('revokes actual mounted unmount ownership and rejects retained raw commands and events', () => {
    const old = attach();
    expect(open('project-a')).toBe(true);
    const id = old.lastRequest();
    old.loaded(id); old.graph();
    expect(confirmed()).toBe(get().projectRevision);
    const raw = getCommandDispatcher()!;
    const batch = getCommandBatchDispatcher()!;
    old.mounted.unmount();
    expect(get().isEngineAttached()).toBe(false);
    expect(confirmed()).toBeNull();
    expect(pending()).toBeNull();
    expect(getCommandDispatcher()).toBeNull();
    expect(getCommandBatchDispatcher()).toBeNull();
    const oldCalls = old.commands.length;
    expect(raw('new_scene', {})).toMatchObject({ success: false });
    expect(batch([{ command: 'new_scene' }])).toMatchObject({ success: false });
    expect(old.commands).toHaveLength(oldCalls);
    old.loaded(id); old.graph();
    const fresh = attach();
    expect(confirmed()).toBeNull();
    expect(pending()).toBeNull();
    fresh.graph();
    expect(confirmed()).toBeNull();
    expect(get().newScene()).toBe(true);
    const newId = fresh.lastRequest();
    old.loaded(newId); fresh.graph();
    expect(confirmed()).toBeNull();
    fresh.loaded(newId); fresh.graph();
    expect(confirmed()).toBe(get().projectRevision);
  });

  it('keeps the replacement mount attached when the older mount cleans up', () => {
    const old = attach();
    expect(open('project-a')).toBe(true);
    const oldId = old.lastRequest();
    old.loaded(oldId);
    const replacement = attach();
    expect(pending()).toBeNull();
    expect(get().generationSceneLoadedRequestId).toBeNull();
    const newRaw = getCommandDispatcher();
    old.mounted.unmount();
    expect(getCommandDispatcher()).toBe(newRaw);
    expect(get().isEngineAttached()).toBe(true);
    old.graph(); replacement.graph();
    expect(confirmed()).toBeNull();
    expect(get().newScene()).toBe(true);
    const id = replacement.lastRequest();
    old.loaded(id); replacement.graph();
    expect(confirmed()).toBeNull();
    replacement.loaded(id); replacement.graph();
    expect(confirmed()).toBe(get().projectRevision);
  });

  it('rerenders the mounted hook with a replacement that is not yet ready, retiring the outgoing owner immediately', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] });
    try {
      const old = attach();
      expect(open('project-a')).toBe(true);
      const oldId = old.lastRequest();
      old.loaded(oldId);
      const raw = getCommandDispatcher()!;
      let ready = false;
      let nextCallback: ((event: unknown) => void) | undefined;
      let nextId: string | undefined;
      old.mounted.rerender({ wasmModule: {
        set_event_callback: cb => { nextCallback = cb; },
        handle_command_batch: () => [{ success: true }],
        handle_command: (cmd, payload) => {
          if (cmd === 'new_scene') nextId = (payload as { requestId?: string }).requestId;
          return ready ? { success: true } : { success: false, error: 'PendingCommands resource not initialized' };
        },
      } });
      expect(getCommandDispatcher()).toBeNull();
      expect(confirmed()).toBeNull();
      expect(pending()).toBeNull();
      expect(raw('new_scene', {})).toMatchObject({ success: false });
      old.loaded(oldId); old.graph();
      ready = true;
      act(() => { vi.advanceTimersToNextFrame(); });
      expect(get().isEngineAttached()).toBe(true);
      expect(get().newScene()).toBe(true);
      expect(typeof nextId).toBe('string');
      old.loaded(nextId);
      act(() => nextCallback!({ type: 'SCENE_GRAPH_UPDATE', payload: { nodes: {}, rootIds: [] } }));
      expect(confirmed()).toBeNull();
      act(() => {
        nextCallback!({ type: 'SCENE_LOADED', payload: { name: 'Untitled', requestId: nextId } });
        nextCallback!({ type: 'SCENE_GRAPH_UPDATE', payload: { nodes: {}, rootIds: [] } });
      });
      expect(confirmed()).toBe(get().projectRevision);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores a queued selection microtask and stale callbacks after retirement', async () => {
    const old = attach();
    expect(open('project-a')).toBe(true);
    const oldCallback = old.currentCallback();
    await act(async () => {
      oldCallback({ type: 'SELECTION_CHANGED', payload: { selectedIds: ['stale'], primaryId: 'stale', primaryName: 'stale' } });
      old.mounted.unmount();
      get().describeObject(null);
      useEditorStore.setState({ selectedIds: new Set(), primaryId: null });
      await Promise.resolve();
    });
    expect(get().primaryId).toBeNull();
    expect(get().selectedIds).toEqual(new Set());
    const oldCount = get().sceneLoadCount;
    old.loaded(old.lastRequest());
    old.graph();
    expect(get().sceneLoadCount).toBe(oldCount);
  });

  it('reattaches under StrictMode without restoring a retired receipt', () => {
    const engine = attach(true);
    expect(get().isEngineAttached()).toBe(true);
    expect(open('project-a')).toBe(true);
    const oldId = engine.lastRequest();
    engine.loaded(oldId); engine.graph();
    expect(confirmed()).toBe(get().projectRevision);
    engine.mounted.unmount();
    expect(confirmed()).toBeNull();
    const next = attach(true);
    engine.loaded(oldId); next.graph();
    expect(confirmed()).toBeNull();
    expect(get().newScene()).toBe(true);
    next.loaded(next.lastRequest()); next.graph();
    expect(confirmed()).toBe(get().projectRevision);
  });

  it('invalidates a confirmed owner on actual engine reset and never revives its old receipt', () => {
    const engine = attach();
    expect(open('project-a')).toBe(true);
    const a = engine.lastRequest();
    engine.loaded(a); engine.graph();
    expect(get().confirmedGenerationSceneRequestId).toBe(a);
    const raw = getCommandDispatcher()!;
    const batch = getCommandBatchDispatcher()!;
    resetEngine();
    expect(getCommandDispatcher()).toBeNull();
    expect(getCommandBatchDispatcher()).toBeNull();
    expect(raw('new_scene', {})).toMatchObject({ success: false });
    expect(batch([{ command: 'new_scene' }])).toMatchObject({ success: false });
    expect(confirmed()).toBeNull();
    expect(get().confirmedGenerationSceneRequestId).toBeNull();
    expect(get().isEngineAttached()).toBe(false);
    engine.loaded(a); engine.graph();
    expect(confirmed()).toBeNull();
  });

  it('binds a new owner on a recovery completion even when the WASM module object is unchanged', () => {
    let revision = 0;
    let recovered: (() => void) | undefined;
    const snapshot = vi.spyOn(engineLifecycle, 'getEngineRecoveryCount').mockImplementation(() => revision);
    const subscription = vi.spyOn(engineLifecycle, 'onEngineRecovered').mockImplementation(listener => {
      recovered = listener;
      return () => { recovered = undefined; };
    });
    try {
      const engine = attach();
      const retiredCallback = engine.currentCallback();
      expect(open('project-a')).toBe(true);
      const id = engine.lastRequest();
      engine.loaded(id); engine.graph();
      expect(confirmed()).toBe(get().projectRevision);
      resetEngine();
      expect(confirmed()).toBeNull();
      // Synthetic notification stands in for the completed reinitialization;
      // useEngineEvents receives the same actual module object, not a rerendered prop.
      act(() => { revision++; recovered!(); });
      expect(get().isEngineAttached()).toBe(true);
      expect(engine.currentCallback()).not.toBe(retiredCallback);
      expect(get().newScene()).toBe(true);
      const fresh = engine.lastRequest();
      act(() => retiredCallback({ type: 'SCENE_LOADED', payload: { name: 'stale', requestId: fresh } }));
      engine.graph();
      expect(confirmed()).toBeNull();
      engine.loaded(fresh); engine.graph();
      expect(confirmed()).toBe(get().projectRevision);
      engine.mounted.unmount();
    } finally {
      subscription.mockRestore();
      snapshot.mockRestore();
    }
  });

  it('retires a waiting attachment on reset so a later ready frame cannot revive it', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] });
    try {
      let ready = false;
      let callback: ((event: unknown) => void) | undefined;
      const handle = vi.fn(() => ready
        ? { success: true }
        : { success: false, error: 'PendingCommands resource not initialized' });
      const engine = {
        handle_command: handle,
        set_event_callback: (cb: (event: unknown) => void) => { callback = cb; },
      };
      renderHook(() => useEngineEvents({ wasmModule: engine }));
      expect(open('project-a')).toBe(false);
      resetEngine();
      ready = true;
      act(() => { vi.advanceTimersToNextFrame(); });
      expect(getCommandDispatcher()).toBeNull();
      expect(pending()).toBeNull();
      const before = get().sceneLoadCount;
      act(() => callback!({ type: 'SCENE_LOADED', payload: { name: 'stale', requestId: 'old' } }));
      expect(get().sceneLoadCount).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves the exact deferred named project across startup reset and blocks saving until its matching graph', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] });
    try {
      const initial = renderHook(() => useEngineEvents({ wasmModule: {
        handle_command: () => ({ success: false, error: 'PendingCommands resource not initialized' }),
        set_event_callback: () => {},
      } }));
      expect(open('project-a')).toBe(false);
      expect(hasDeferredSceneLoad()).toBe(true);
      resetEngine();
      expect(hasDeferredSceneLoad()).toBe(true);
      initial.unmount();
      const commands: string[] = [];
      let callback: ((event: unknown) => void) | undefined;
      let requestId: string | undefined;
      renderHook(() => useEngineEvents({ wasmModule: {
        handle_command: (command: string, payload: unknown) => {
          commands.push(command);
          if (command === 'load_scene') requestId = (payload as { requestId?: string }).requestId;
          return { success: true };
        },
        set_event_callback: cb => { callback = cb; },
      } }));
      expect(commands.filter(cmd => cmd === 'load_scene')).toHaveLength(1);
      expect(hasDeferredSceneLoad()).toBe(false);
      expect(typeof requestId).toBe('string');
      get().saveScene('before-graph');
      get().saveToCloud('before-graph');
      expect(getCommandDispatcher()!('export_scene', {})).toMatchObject({ success: false });
      expect(commands).not.toContain('export_scene');
      act(() => callback!({ type: 'SCENE_LOADED', payload: { name: 'Untitled', requestId } }));
      get().saveScene('before-graph');
      expect(commands).not.toContain('export_scene');
      act(() => callback!({ type: 'SCENE_GRAPH_UPDATE', payload: { nodes: {}, rootIds: [] } }));
      get().saveToCloud('after-graph');
      expect(commands.filter(cmd => cmd === 'export_scene')).toHaveLength(1);
      expect(get().generationRecoverySaveRevision).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels a preserved deferred recovery when the project revision changes', () => {
    expect(open('project-a')).toBe(false);
    resetEngine();
    expect(hasDeferredSceneLoad()).toBe(true);
    get().setProjectId('project-b');
    expect(hasDeferredSceneLoad()).toBe(false);
    expect(get().generationRecoverySaveRevision).toBeNull();
    const replacement = attach();
    expect(replacement.commands).toEqual([]);
  });

  it('does not replay a preserved recovery if the owning page cancels before attachment', () => {
    expect(open('project-a')).toBe(false);
    resetEngine();
    expect(hasDeferredSceneLoad()).toBe(true);
    cancelDeferredSceneLoad();
    expect(hasDeferredSceneLoad()).toBe(false);
    const replacement = attach();
    expect(replacement.commands).toEqual([]);
    expect(confirmed()).toBeNull();
  });

  it('does not replay a deferred opening under another project revision', () => {
    expect(open('project-a')).toBe(false);
    get().setProjectId('project-b');
    const engine = attach();
    expect(engine.commands).toEqual([]);
    expect(confirmed()).toBeNull();
    expect(pending()).toBeNull();
  });

  it('deferred project open cannot be confirmed before the engine attaches and checks its receipt', () => {
    expect(open('project-a')).toBe(false);
    expect(confirmed()).toBeNull();
    const engine = attach();
    expect(confirmed()).toBeNull();
    engine.loaded(engine.lastRequest()); engine.graph();
    expect(confirmed()).toBe(get().projectRevision);
  });
});
