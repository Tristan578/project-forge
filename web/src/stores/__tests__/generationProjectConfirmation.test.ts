// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
vi.mock('@/lib/audio/entityAudioGraph', () => ({
  releaseEntityAudio: vi.fn(), resetEntityAudioGraphForScene: vi.fn(),
}));
vi.mock('@/lib/scripting/useScriptRunner', () => ({ getScriptGameEventCallback: () => undefined }));
vi.mock('@/lib/toast', () => ({
  showError: vi.fn(), showPersistentError: vi.fn(), dismissToast: vi.fn(), showSuccess: vi.fn(), showInfo: vi.fn(),
}));
import { useEditorStore } from '@/stores/editorStore';
import { setSceneDispatcher } from '@/stores/slices/sceneSlice';
import { useEngineEvents } from '@/hooks/useEngineEvents';
import { resetEngine } from '@/hooks/useEngine';
import { sceneFixture } from '@/lib/scenes/__tests__/sceneFixture';

const get = useEditorStore.getState;
const open = (projectId: string) => {
  get().setProjectId(projectId);
  return get().loadScene(JSON.stringify(sceneFixture('Untitled')), { deferUntilEngineAttaches: true, projectSet: 'own' });
};
const confirmed = () => get().confirmedGenerationProjectRevision;
const pending = () => get().pendingGenerationProjectRevision;
const attach = () => {
  let callback: ((event: unknown) => void) | undefined;
  let answer: 'accept' | 'reject' | 'throw' = 'accept';
  const commands: Array<{ command: string; requestId?: string }> = [];
  const engine = {
    set_event_callback: (cb: (event: unknown) => void) => { callback = cb; },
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
  const mounted = renderHook(() => useEngineEvents({ wasmModule: engine }));
  const event = (type: string, payload: unknown) => act(() => callback!({ type, payload }));
  return {
    mounted, commands, setAnswer: (value: typeof answer) => { answer = value; },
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

  it('invalidates a confirmed owner on actual engine reset and never revives its old receipt', () => {
    const engine = attach();
    expect(open('project-a')).toBe(true);
    const a = engine.lastRequest();
    engine.loaded(a); engine.graph();
    expect(get().confirmedGenerationSceneRequestId).toBe(a);
    resetEngine();
    expect(confirmed()).toBeNull();
    expect(get().confirmedGenerationSceneRequestId).toBeNull();
    expect(get().isEngineAttached()).toBe(false);
    engine.loaded(a); engine.graph();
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
