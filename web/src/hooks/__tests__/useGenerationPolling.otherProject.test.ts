/**
 * A result goes into the project it was made for, also when another one is open by then.
 * Both stores are real; the server and the engine are not.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { useGenerationStore } from '@/stores/generationStore';
import { useGenerationPolling } from '../useGenerationPolling';
import { generationHandlers } from '@/lib/chat/handlers/generationHandlers';
import { cancelDeferredSceneLoad, setSceneDispatcher } from '@/stores/slices/sceneSlice';
import { handleTransformEvent } from '../events/transformEvents';
import { showPersistentError, showSuccess } from '@/lib/toast';

vi.mock('@/lib/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/toast')>()),
  showPersistentError: vi.fn(), showSuccess: vi.fn(),
}));

const SKY = 'https://cdn.example.com/sky.png';
const engine = vi.fn();
const server = vi.fn<(url: string, body?: string, method?: string) => Response | Promise<Response>>();
const openReady = (projectId: string) => {
  useEditorStore.getState().setProjectId(projectId);
  useEditorStore.getState().loadScene(JSON.stringify({ name: projectId, entities: [] }), { deferUntilEngineAttaches: true, projectSet: 'own' });
  handleTransformEvent('SCENE_LOADED', { name: projectId }, useEditorStore.setState, useEditorStore.getState);
};
const open = (projectId: string) => act(async () => {
  openReady(projectId);
  await vi.advanceTimersByTimeAsync(3100);
});
const skies = () => engine.mock.calls.filter(([command]) => command === 'set_custom_skybox');
const calls = (path: string) => server.mock.calls.filter(([url]) => url.includes(path));
const theJob = () => Object.values(useGenerationStore.getState().jobs)[0];

function answer(url: string): Response {
  if (url === SKY) return { ok: true, blob: async () => new Blob(['sky'], { type: 'image/png' }) } as Response;
  if (url.startsWith('/api/generate/skybox/status')) return Response.json({ jobId: 'sky-1', status: 'completed', progress: 100, resultUrl: SKY });
  return Response.json({ job: { id: 'row-1' } });
}

/** What the skybox tool does once the server took the request. */
const startSky = () => act(async () => {
  useGenerationStore.getState().addJob({
    id: 'gen-1', jobId: 'sky-1', type: 'skybox', prompt: 'two moons', status: 'pending', progress: 0,
    provider: 'meshy', createdAt: 0, usageId: 'use-1',
  });
  await vi.advanceTimersByTimeAsync(0);
});

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  engine.mockReset();
  server.mockReset().mockImplementation(answer);
  vi.mocked(showSuccess).mockClear();
  vi.mocked(showPersistentError).mockClear();
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => server(String(url), init?.body as string | undefined, init?.method));
  localStorage.removeItem('forge-failed-refunds');
  setCommandDispatcher(engine);
  useGenerationStore.setState({ jobs: {}, durableCompletionEnabled: false });
  openReady('project-a');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  cancelDeferredSceneLoad();
  useEditorStore.getState().setProjectId(null);
});

describe('a generation of a project that is no longer open', () => {
  it('waits for its project and is put there', async () => {
    let done = false;
    server.mockImplementation((url) => (url.includes('/status') && !done ? Response.json({ status: 'processing', progress: 10 }) : answer(url)));
    renderHook(() => useGenerationPolling());
    await startSky();
    done = true;

    await open('project-b');
    expect(skies()).toEqual([]);

    await open('project-a');
    await vi.waitFor(() => expect(skies()).toHaveLength(1));
    expect(theJob()?.status).toBe('completed');
  });

  it('is neither put into the other project nor given up when that one is opened during the download', async () => {
    let deliver!: () => void;
    server.mockImplementation((url) => (url === SKY && calls(SKY).length === 1
      ? new Promise((resolve) => { deliver = () => resolve(answer(SKY)); })
      : answer(url)));
    renderHook(() => useGenerationPolling());
    await startSky();
    await vi.waitFor(() => expect(calls(SKY)).toHaveLength(1));

    await open('project-b');
    await act(async () => { deliver(); await vi.advanceTimersByTimeAsync(0); });
    await vi.waitFor(() => expect(theJob()?.status).toBe('pending'));
    expect(skies()).toEqual([]);
    expect(calls('/api/generate/refund')).toEqual([]);

    await open('project-a');
    await vi.waitFor(() => expect(skies()).toHaveLength(1));
  });

  it('is not marked as imported when the server had finished it and the project changes during the download', async () => {
    let deliver!: () => void;
    server.mockImplementation((url) => {
      if (url === '/api/jobs?status=active') {
        return Response.json({ durableCompletionEnabled: true, jobs: [{
          id: 'row-1', providerJobId: 'sky-1', provider: 'meshy', type: 'skybox', prompt: 'two moons', status: 'completed',
          progress: 100, createdAt: '2026-12-01T00:00:00Z', parameters: { projectId: 'project-a', durable: true },
        }] });
      }
      if (url === '/api/jobs/row-1') return Response.json({ status: 'completed', resultUrl: SKY, resultMeta: null, errorMessage: null });
      return url === SKY && calls(SKY).length === 1 ? new Promise((resolve) => { deliver = () => resolve(answer(SKY)); }) : answer(url);
    });
    const imported = () => calls('/api/jobs/row-1').filter(([, body]) => body !== undefined && JSON.parse(body).imported === true);
    renderHook(() => useGenerationPolling());
    await act(async () => { await useGenerationStore.getState().hydrateFromServer(); });
    await vi.waitFor(() => expect(calls(SKY)).toHaveLength(1));

    await open('project-b');
    await act(async () => { deliver(); await vi.advanceTimersByTimeAsync(0); });
    await vi.waitFor(() => expect(theJob()).toMatchObject({ status: 'downloading', needsCompletionSync: true }));
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(skies()).toEqual([]);
    expect(imported()).toEqual([]);

    await open('project-a');
    await vi.waitFor(() => expect(skies()).toHaveLength(1));
    expect(imported()).not.toEqual([]);
    expect(calls('/status')).toEqual([]);
    expect(theJob()?.needsCompletionSync).toBe(false);
  });

  it('reuses a saved terminal row after deferral even when durable completion is now disabled', async () => {
    let deliver!: () => void;
    server.mockImplementation((url) => {
      if (url === '/api/jobs?status=active') {
        return Response.json({ durableCompletionEnabled: false, jobs: [{
          id: 'row-1', providerJobId: 'sky-1', provider: 'meshy', type: 'skybox', prompt: 'two moons', status: 'completed',
          progress: 100, createdAt: '2026-12-01T00:00:00Z', tokenUsageId: 'use-1', parameters: { projectId: 'project-a', durable: true },
        }] });
      }
      if (url === '/api/jobs/row-1') return Response.json({ status: 'completed', resultUrl: SKY, resultMeta: null, errorMessage: null });
      // The DB row already has the final result; the original provider id no
      // longer resolves. Falling through to it would lose/refund paid work.
      if (url.includes('/status')) return Response.json({ error: 'Provider job no longer available' }, { status: 404 });
      return url === SKY && calls(SKY).length === 1 ? new Promise((resolve) => { deliver = () => resolve(answer(SKY)); }) : answer(url);
    });
    const imported = () => calls('/api/jobs/row-1').filter(([, body]) => body !== undefined && JSON.parse(body).imported === true);
    renderHook(() => useGenerationPolling());
    await act(async () => { await useGenerationStore.getState().hydrateFromServer(); });
    await vi.waitFor(() => expect(calls(SKY)).toHaveLength(1));
    await open('project-b');
    await act(async () => { deliver(); await vi.advanceTimersByTimeAsync(0); });
    expect(skies()).toEqual([]);
    expect(imported()).toEqual([]);

    await open('project-a');
    await vi.waitFor(() => expect(theJob()?.status).toBe('completed'));
    expect(skies()).toHaveLength(1);
    expect(calls('/status')).toEqual([]);
    expect(calls('/api/generate/refund')).toEqual([]);
    expect(imported().length).toBeGreaterThan(0);
    expect(theJob()?.needsCompletionSync).toBe(false);
  });

  it('preserves an authoritative DB result reached by a normal durable poll when import is deferred', async () => {
    let deliver!: () => void;
    server.mockImplementation((url) => {
      if (url === '/api/jobs/row-1') return Response.json({ status: 'completed', resultUrl: SKY, resultMeta: null, errorMessage: null });
      if (url.includes('/status')) return Response.json({ error: 'Provider job no longer available' }, { status: 404 });
      return url === SKY && calls(SKY).length === 1 ? new Promise((resolve) => { deliver = () => resolve(answer(SKY)); }) : answer(url);
    });
    const imported = () => calls('/api/jobs/row-1').filter(([, body]) => body !== undefined && JSON.parse(body).imported === true);
    useGenerationStore.setState({ durableCompletionEnabled: true, jobs: {
      'live-job': {
        id: 'live-job', jobId: 'sky-1', type: 'skybox', prompt: 'two moons', status: 'pending', progress: 0,
        provider: 'meshy', createdAt: 0, projectId: 'project-a', usageId: 'use-1', durable: true, dbId: 'row-1',
      },
    } });
    renderHook(() => useGenerationPolling());
    await vi.waitFor(() => expect(calls(SKY)).toHaveLength(1));
    await open('project-b');
    useGenerationStore.setState({ durableCompletionEnabled: false });
    await act(async () => { deliver(); await vi.advanceTimersByTimeAsync(0); });
    await vi.waitFor(() => expect(theJob()).toMatchObject({ status: 'downloading', needsCompletionSync: true }));
    expect(skies()).toEqual([]);
    expect(imported()).toEqual([]);

    await open('project-a');
    await vi.waitFor(() => expect(skies()).toHaveLength(1));
    expect(calls('/status')).toEqual([]);
    expect(calls('/api/generate/refund')).toEqual([]);
    expect(imported().length).toBeGreaterThan(0);
    expect(theJob()?.needsCompletionSync).toBe(false);
  });

  it('does not create an ownerless duplicate of an already tracked DB row on editor remount', async () => {
    useGenerationStore.setState({ jobs: {
      'live-row': {
        id: 'live-row', jobId: 'sky-1', dbId: 'row-1', type: 'skybox', prompt: 'two moons', status: 'pending', progress: 0,
        provider: 'meshy', createdAt: 0, projectId: 'project-a', usageId: 'use-1',
      },
    } });
    openReady('project-b');
    server.mockImplementation((url) => url === '/api/jobs?status=active'
      ? Response.json({ jobs: [{
        id: 'row-1', providerJobId: 'sky-1', provider: 'meshy', type: 'skybox', prompt: 'two moons', status: 'pending',
        progress: 0, createdAt: '2026-12-01T00:00:00Z', tokenUsageId: 'use-1', parameters: {},
      }] })
      : answer(url));
    renderHook(() => useGenerationPolling());
    await act(async () => { await useGenerationStore.getState().hydrateFromServer(); await vi.advanceTimersByTimeAsync(3100); });
    // Exact same DB row, no historical owner field. It already has a stronger
    // local owner; remount must not create a second unowned/polled record.
    expect(skies()).toEqual([]);
    expect(Object.keys(useGenerationStore.getState().jobs)).toEqual(['live-row']);
    expect(theJob()?.projectId).toBe('project-a');
    expect(calls('/status')).toEqual([]);
    await open('project-a');
    await vi.waitFor(() => expect(skies()).toHaveLength(1));
    expect(theJob()?.status).toBe('completed');
  });

  it('adopts a saved terminal row into its existing local identity rather than polling expired provider state', async () => {
    useGenerationStore.setState({ jobs: {
      'live-row': {
        id: 'live-row', jobId: 'sky-1', dbId: 'row-1', type: 'skybox', prompt: 'two moons', status: 'pending', progress: 0,
        provider: 'meshy', createdAt: 0, projectId: 'project-a', usageId: 'use-1', durable: true,
      },
    } });
    openReady('project-b');
    server.mockImplementation((url) => {
      if (url === '/api/jobs?status=active') return Response.json({ durableCompletionEnabled: false, jobs: [{
        id: 'row-1', providerJobId: 'sky-1', provider: 'meshy', type: 'skybox', prompt: 'two moons', status: 'completed',
        progress: 100, createdAt: '2026-12-01T00:00:00Z', tokenUsageId: 'use-1', parameters: { projectId: 'project-a', durable: true },
      }] });
      if (url === '/api/jobs/row-1') return Response.json({ status: 'completed', resultUrl: SKY, resultMeta: null, errorMessage: null });
      if (url.includes('/status')) return Response.json({ error: 'Provider job no longer available' }, { status: 404 });
      return answer(url);
    });
    renderHook(() => useGenerationPolling());
    await act(async () => { await useGenerationStore.getState().hydrateFromServer(); await vi.advanceTimersByTimeAsync(0); });
    expect(Object.keys(useGenerationStore.getState().jobs)).toEqual(['live-row']);
    expect(theJob()).toMatchObject({ status: 'downloading', needsCompletionSync: true, projectId: 'project-a' });
    expect(skies()).toEqual([]);
    await open('project-a');
    await vi.waitFor(() => expect(skies()).toHaveLength(1));
    expect(calls('/status')).toEqual([]);
    expect(calls('/api/generate/refund')).toEqual([]);
    expect(theJob()).toMatchObject({ status: 'completed', needsCompletionSync: false });
  });

  it('does not import twice when remount discovers a saved terminal row during a provider download', async () => {
    let deliver!: () => void;
    useGenerationStore.setState({ jobs: {
      'live-row': {
        id: 'live-row', jobId: 'sky-1', dbId: 'row-1', type: 'skybox', prompt: 'two moons', status: 'pending', progress: 0,
        provider: 'meshy', createdAt: 0, projectId: 'project-a', usageId: 'use-1',
      },
    } });
    server.mockImplementation((url) => {
      if (url === '/api/jobs?status=active') return Response.json({ jobs: [{
        id: 'row-1', providerJobId: 'sky-1', provider: 'meshy', type: 'skybox', prompt: 'two moons', status: 'completed',
        progress: 100, createdAt: '2026-12-01T00:00:00Z', tokenUsageId: 'use-1', parameters: { projectId: 'project-a', durable: true },
      }] });
      if (url === '/api/jobs/row-1') return Response.json({ status: 'completed', resultUrl: SKY, resultMeta: null, errorMessage: null });
      if (url === SKY && calls(SKY).length === 1) return new Promise((resolve) => { deliver = () => resolve(answer(SKY)); });
      return answer(url);
    });
    renderHook(() => useGenerationPolling());
    await vi.waitFor(() => expect(calls(SKY)).toHaveLength(1));
    await act(async () => { await useGenerationStore.getState().hydrateFromServer(); await vi.advanceTimersByTimeAsync(0); });
    await vi.waitFor(() => expect(skies()).toHaveLength(1));
    expect(Object.keys(useGenerationStore.getState().jobs)).toEqual(['live-row']);
    expect(theJob()).toMatchObject({ status: 'completed', needsCompletionSync: false });
    await act(async () => { deliver(); await vi.advanceTimersByTimeAsync(3100); });
    expect(skies()).toHaveLength(1);
    expect(calls('/api/generate/refund')).toEqual([]);
    expect(theJob()).toMatchObject({ status: 'completed', needsCompletionSync: false });
  });

  it('settles one durable row once across a live durable download and actual hook remount', async () => {
    const releases: Array<() => void> = [];
    useGenerationStore.setState({ durableCompletionEnabled: true, jobs: {
      'live-row': {
        id: 'live-row', jobId: 'sky-1', dbId: 'row-1', type: 'skybox', prompt: 'two moons', status: 'pending', progress: 0,
        provider: 'meshy', createdAt: 0, projectId: 'project-a', usageId: 'use-1', durable: true,
      },
    } });
    server.mockImplementation((url) => {
      if (url === '/api/jobs?status=active') return Response.json({ durableCompletionEnabled: true, jobs: [{
        id: 'row-1', providerJobId: 'sky-1', provider: 'meshy', type: 'skybox', prompt: 'two moons', status: 'completed',
        progress: 100, createdAt: '2026-12-01T00:00:00Z', tokenUsageId: 'use-1', parameters: { projectId: 'project-a', durable: true },
      }] });
      if (url === '/api/jobs/row-1') return Response.json({ status: 'completed', resultUrl: SKY, resultMeta: null, errorMessage: null });
      if (url === SKY) return new Promise((resolve) => { releases.push(() => resolve(answer(SKY))); });
      return answer(url);
    });
    const original = renderHook(() => useGenerationPolling());
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    original.unmount();
    renderHook(() => useGenerationPolling());
    await act(async () => { await useGenerationStore.getState().hydrateFromServer(); await vi.advanceTimersByTimeAsync(100); });
    await act(async () => { releases[0](); await vi.advanceTimersByTimeAsync(100); });
    await act(async () => { releases.slice(1).forEach((release) => release()); await vi.advanceTimersByTimeAsync(3100); });
    expect(skies()).toHaveLength(1);
    expect(calls(SKY)).toHaveLength(1);
    expect(calls('/api/generate/refund')).toEqual([]);
    expect(theJob()).toMatchObject({ status: 'completed', needsCompletionSync: false });
  });

  it('releases a stalled durable import after its deadline and rejects the old artifact when it eventually arrives', async () => {
    let finishOld!: () => void;
    useGenerationStore.setState({ durableCompletionEnabled: true, jobs: { 'live-row': {
      id: 'live-row', jobId: 'sky-1', dbId: 'row-1', type: 'skybox', prompt: 'two moons', status: 'pending', progress: 0,
      provider: 'meshy', createdAt: 0, projectId: 'project-a', usageId: 'use-1', durable: true,
    } } });
    server.mockImplementation((url) => {
      if (url === '/api/jobs?status=active') return Response.json({ durableCompletionEnabled: true, jobs: [{
        id: 'row-1', providerJobId: 'sky-1', provider: 'meshy', type: 'skybox', prompt: 'two moons', status: 'completed',
        progress: 100, createdAt: '2026-12-01T00:00:00Z', parameters: { projectId: 'project-a', durable: true },
      }] });
      if (url === '/api/jobs/row-1') return Response.json({ status: 'completed', resultUrl: SKY, resultMeta: null, errorMessage: null });
      if (url === SKY && calls(SKY).length === 1) return new Promise((resolve) => { finishOld = () => resolve(answer(SKY)); });
      return answer(url);
    });
    const original = renderHook(() => useGenerationPolling());
    await vi.waitFor(() => expect(calls(SKY)).toHaveLength(1));
    original.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1); });
    expect(skies()).toEqual([]);
    expect(calls('/api/generate/refund')).toEqual([]);
    renderHook(() => useGenerationPolling());
    await act(async () => { await useGenerationStore.getState().hydrateFromServer(); await vi.advanceTimersByTimeAsync(100); });
    await vi.waitFor(() => expect(skies()).toHaveLength(1));
    await act(async () => { finishOld(); await vi.advanceTimersByTimeAsync(100); });
    expect(skies()).toHaveLength(1);
    expect(calls(SKY)).toHaveLength(2);
    expect(calls('/api/generate/refund')).toEqual([]);
    expect(theJob()).toMatchObject({ status: 'completed', needsCompletionSync: false });
  });

  it('reconciles a row visible to hydration before its original POST acknowledgement returns', async () => {
    let acknowledge!: () => void;
    server.mockImplementation((url, body) => {
      if (url === '/api/jobs' && body) return new Promise((resolve) => { acknowledge = () => resolve(answer(url)); });
      if (url === '/api/jobs?status=active') {
        const submitted = JSON.parse(calls('/api/jobs')[0]![1]!);
        return Response.json({ jobs: [{ ...submitted, id: 'row-1', status: 'pending', progress: 0, createdAt: '2026-12-01T00:00:00Z' }] });
      }
      return answer(url);
    });
    await startSky();
    await act(async () => { await useGenerationStore.getState().hydrateFromServer(); });
    await act(async () => { acknowledge(); await vi.advanceTimersByTimeAsync(0); });
    expect(Object.keys(useGenerationStore.getState().jobs)).toEqual(['gen-1']);
    expect(theJob()).toMatchObject({ dbId: 'row-1', projectId: 'project-a' });
    renderHook(() => useGenerationPolling());
    await vi.waitFor(() => expect(skies()).toHaveLength(1));
    expect(calls('/status')).toHaveLength(1);
  });

  it('recovers a stored completion instead of refunding an expired provider when QStash is disabled', async () => {
    useGenerationStore.setState({ durableCompletionEnabled: false, jobs: {
      'live-row': {
        id: 'live-row', jobId: 'sky-1', dbId: 'row-1', type: 'skybox', prompt: 'two moons', status: 'pending', progress: 0,
        provider: 'meshy', createdAt: 0, projectId: 'project-a', usageId: 'use-1', durable: true,
      },
    } });
    server.mockImplementation((url) => {
      if (url === '/api/jobs/row-1') return Response.json({ status: 'completed', resultUrl: SKY, resultMeta: null, errorMessage: null });
      if (url.includes('/status')) return Response.json({ error: 'Provider unavailable' }, { status: 404 });
      return answer(url);
    });
    renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(skies()).toHaveLength(1);
    expect(calls('/api/generate/refund')).toEqual([]);
    expect(theJob()?.status).toBe('completed');
  });

  it('stops an expired provider loop while the saved row is unavailable, then recovers on reopen', async () => {
    let available = false;
    useGenerationStore.setState({ durableCompletionEnabled: false, jobs: {
      'live-row': {
        id: 'live-row', jobId: 'sky-1', dbId: 'row-1', type: 'skybox', prompt: 'two moons', status: 'pending', progress: 0,
        provider: 'meshy', createdAt: 0, projectId: 'project-a', usageId: 'use-1', durable: true,
      },
    } });
    server.mockImplementation((url) => {
      if (url === '/api/jobs/row-1') return available
        ? Response.json({ status: 'completed', resultUrl: SKY, resultMeta: null, errorMessage: null })
        : Response.json({ error: 'Temporary store failure' }, { status: 503 });
      if (url.includes('/status')) return Response.json({ error: 'Provider unavailable' }, { status: 404 });
      return answer(url);
    });
    const first = renderHook(() => useGenerationPolling());
    await vi.waitFor(() => expect(theJob()).toMatchObject({ status: 'pending', needsCompletionSync: true }));
    await act(async () => { await vi.advanceTimersByTimeAsync(6 * 60 * 1000); });
    expect(calls('/status')).toHaveLength(1);
    expect(calls('/api/generate/refund')).toEqual([]);
    expect(skies()).toEqual([]);
    first.unmount();
    available = true;
    renderHook(() => useGenerationPolling());
    await vi.waitFor(() => expect(skies()).toHaveLength(1));
    expect(theJob()).toMatchObject({ status: 'completed', needsCompletionSync: false });
    expect(calls('/api/generate/refund')).toEqual([]);
  });

  it('waits for the named project load confirmation, not just its optimistic ID', async () => {
    setSceneDispatcher(null);
    useEditorStore.getState().setProjectId('cold-project');
    useEditorStore.getState().loadScene(JSON.stringify({ name: 'Cold scene', entities: [] }), { deferUntilEngineAttaches: true, projectSet: 'own' });
    useGenerationStore.setState({ jobs: {
      'live-row': {
        id: 'live-row', jobId: 'sky-1', dbId: 'row-1', type: 'skybox', prompt: 'two moons', status: 'downloading', progress: 100,
        provider: 'meshy', createdAt: 0, projectId: 'cold-project', needsCompletionSync: true, durable: true,
      },
    } });
    server.mockImplementation((url) => url === '/api/jobs/row-1'
      ? Response.json({ status: 'completed', resultUrl: SKY, resultMeta: null, errorMessage: null })
      : answer(url));
    renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect(skies()).toEqual([]);
    expect(calls('/api/jobs/row-1').filter(([, body]) => body !== undefined && JSON.parse(body).imported === true)).toEqual([]);
    await act(async () => { setCommandDispatcher(engine); await vi.advanceTimersByTimeAsync(100); });
    expect(skies()).toEqual([]);
    await act(async () => {
      handleTransformEvent('SCENE_LOADED', { name: 'Cold scene' }, useEditorStore.setState, useEditorStore.getState);
      await vi.advanceTimersByTimeAsync(100);
    });
    await vi.waitFor(() => expect(skies()).toHaveLength(1));
    expect(theJob()?.status).toBe('completed');
  });

  it('does not import into the outgoing scene when the named project load is rejected', async () => {
    useEditorStore.getState().setProjectId('rejected-project');
    engine.mockImplementation((command) => command === 'load_scene' ? { success: false, error: 'Scene refused' } : undefined);
    expect(useEditorStore.getState().loadScene(JSON.stringify({ name: 'Rejected', entities: [] }), { deferUntilEngineAttaches: true, projectSet: 'own' })).toBe(false);
    engine.mockImplementation(() => undefined);
    useGenerationStore.setState({ jobs: { 'live-row': {
      id: 'live-row', jobId: 'sky-1', dbId: 'row-1', type: 'skybox', prompt: 'two moons', status: 'downloading', progress: 100,
      provider: 'meshy', createdAt: 0, projectId: 'rejected-project', needsCompletionSync: true, durable: true,
    } } });
    server.mockImplementation((url) => url === '/api/jobs/row-1'
      ? Response.json({ status: 'completed', resultUrl: SKY, resultMeta: null, errorMessage: null }) : answer(url));
    renderHook(() => useGenerationPolling());
    await act(async () => {
      handleTransformEvent('SCENE_LOADED', { name: 'Outgoing' }, useEditorStore.setState, useEditorStore.getState);
      await vi.advanceTimersByTimeAsync(3100);
    });
    expect(skies()).toEqual([]);
    expect(calls('/api/generate/refund')).toEqual([]);
    expect(calls('/api/jobs/row-1').filter(([, body]) => body !== undefined && JSON.parse(body).imported === true)).toEqual([]);
    await open('rejected-project');
    await vi.waitFor(() => expect(skies()).toHaveLength(1));
    expect(theJob()?.status).toBe('completed');
  });

  it('preserves a completed saved result when an old provider refund request is already in flight', async () => {
    let finishRefund!: () => void;
    let rowCompleted = false;
    useGenerationStore.setState({ jobs: { 'live-row': {
      id: 'live-row', jobId: 'sky-1', dbId: 'row-1', type: 'skybox', prompt: 'two moons', status: 'pending', progress: 0,
      provider: 'meshy', createdAt: 0, projectId: 'project-a', usageId: 'use-1', durable: true,
    } } });
    server.mockImplementation((url) => {
      if (url === '/api/jobs?status=active') return Response.json({ jobs: [{
        id: 'row-1', providerJobId: 'sky-1', provider: 'meshy', type: 'skybox', prompt: 'two moons', status: 'completed',
        progress: 100, createdAt: '2026-12-01T00:00:00Z', parameters: { projectId: 'project-a', durable: true },
      }] });
      if (url === '/api/jobs/row-1') return Response.json(rowCompleted
        ? { status: 'completed', resultUrl: SKY, resultMeta: null, errorMessage: null }
        : { status: 'processing', resultUrl: null, resultMeta: null, errorMessage: null });
      if (url.includes('/status')) return Response.json({ error: 'Provider unavailable' }, { status: 404 });
      if (url === '/api/generate/refund') return new Promise((resolve) => { finishRefund = () => resolve(Response.json({ error: 'The saved row is complete' }, { status: 409 })); });
      return answer(url);
    });
    renderHook(() => useGenerationPolling());
    await vi.waitFor(() => expect(calls('/api/generate/refund')).toHaveLength(1));
    rowCompleted = true;
    await act(async () => { await useGenerationStore.getState().hydrateFromServer(); await vi.advanceTimersByTimeAsync(100); });
    await vi.waitFor(() => expect(skies()).toHaveLength(1));
    await act(async () => { finishRefund(); await vi.advanceTimersByTimeAsync(3100); });
    expect(skies()).toHaveLength(1);
    expect(theJob()).toMatchObject({ status: 'completed', needsCompletionSync: false });
    expect(calls('/api/jobs/row-1').filter(([, body]) => body !== undefined && JSON.parse(body).status === 'failed')).toEqual([]);
    expect(calls('/api/generate/refund')).toHaveLength(1);
  });

  it('re-reads a newly completed saved row after a guarded provider-failure refund conflict', async () => {
    let rowCompleted = false;
    useGenerationStore.setState({ jobs: { 'live-row': {
      id: 'live-row', jobId: 'sky-1', dbId: 'row-1', type: 'skybox', prompt: 'two moons', status: 'pending', progress: 0,
      provider: 'meshy', createdAt: 0, projectId: 'project-a', usageId: 'use-1', durable: true,
    } } });
    server.mockImplementation((url, body) => {
      if (url === '/api/jobs/row-1') return Response.json(rowCompleted
        ? { status: 'completed', resultUrl: SKY, resultMeta: null, errorMessage: null }
        : { status: 'processing', resultUrl: null, resultMeta: null, errorMessage: null });
      if (url.includes('/status')) return Response.json({ error: 'Provider unavailable' }, { status: 404 });
      if (url === '/api/generate/refund') {
        expect(JSON.parse(body!)).toEqual({ usageId: 'use-1', providerFailure: true, generationJobId: 'row-1' });
        rowCompleted = true;
        return Response.json({ error: 'The saved row is complete' }, { status: 409 });
      }
      return answer(url);
    });
    renderHook(() => useGenerationPolling());
    await vi.waitFor(() => expect(skies()).toHaveLength(1));
    expect(theJob()?.status).toBe('completed');
    expect(calls('/api/generate/refund')).toHaveLength(1);
    expect(calls('/api/jobs/row-1').filter(([, body]) => body !== undefined && JSON.parse(body).status === 'failed')).toEqual([]);
  });

  it.each(['transport', 'server', 'missing-receipt'])('recovers completion after an unconfirmed guarded claim (%s), without hydration or failed PATCH', async (failure) => {
    let rowCompleted = false;
    useGenerationStore.setState({ durableCompletionEnabled: false, jobs: { 'live-row': {
      id: 'live-row', jobId: 'sky-1', dbId: 'row-1', type: 'skybox', prompt: 'two moons', status: 'pending', progress: 0,
      provider: 'meshy', createdAt: 0, projectId: 'project-a', usageId: 'use-1', durable: true,
    } } });
    server.mockImplementation((url, body) => {
      if (url === '/api/jobs/row-1' && body === undefined) return Response.json(rowCompleted
        ? { status: 'completed', resultUrl: SKY, resultMeta: null, errorMessage: null }
        : { status: 'processing', resultUrl: null, resultMeta: null, errorMessage: null });
      if (url.includes('/status')) return Response.json({ error: 'Provider unavailable' }, { status: 404 });
      if (url === '/api/generate/refund') {
        rowCompleted = true; // callback commits independently; no hydration
        if (failure === 'transport') return Promise.reject(new Error('network failure before claim'));
        if (failure === 'missing-receipt') return Response.json({ success: true });
        return Response.json({ error: 'unconfirmed claim' }, { status: 503 });
      }
      return answer(url);
    });
    renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(calls('/api/generate/refund')).toHaveLength(3);
    expect(calls('/api/generate/refund').every(([, , method]) => method === 'PUT')).toBe(true);
    expect(calls('/api/jobs/row-1').filter(([, body]) => body !== undefined && JSON.parse(body).status === 'failed')).toEqual([]);
    expect(skies()).toHaveLength(1);
    expect(theJob()?.status).toBe('completed');
    expect(showSuccess).not.toHaveBeenCalledWith('Tokens refunded for the failed generation.');
  });

  it('defers an active saved row after an unconfirmed claim with no hot loop, then recovers on reopen', async () => {
    let rowCompleted = false;
    useGenerationStore.setState({ durableCompletionEnabled: false, jobs: { 'live-row': {
      id: 'live-row', jobId: 'sky-1', dbId: 'row-1', type: 'skybox', prompt: 'two moons', status: 'pending', progress: 0,
      provider: 'meshy', createdAt: 0, projectId: 'project-a', usageId: 'use-1', durable: true,
    } } });
    server.mockImplementation((url, body) => {
      if (url === '/api/jobs/row-1' && body === undefined) return Response.json(rowCompleted
        ? { status: 'completed', resultUrl: SKY, resultMeta: null, errorMessage: null }
        : { status: 'processing', resultUrl: null, resultMeta: null, errorMessage: null });
      if (url.includes('/status')) return Response.json({ error: 'Provider unavailable' }, { status: 404 });
      if (url === '/api/generate/refund') return Response.json({ error: 'Old deployment has no claim method' }, { status: 405 });
      return answer(url);
    });
    renderHook(() => useGenerationPolling());
    await vi.waitFor(() => expect(theJob()).toMatchObject({ status: 'pending', needsCompletionSync: true }));
    await act(async () => { await vi.advanceTimersByTimeAsync(6 * 60 * 1000); });
    expect(calls('/status')).toHaveLength(1);
    expect(calls('/api/generate/refund')).toHaveLength(1);
    expect(calls('/api/generate/refund')[0][2]).toBe('PUT');
    expect(calls('/api/jobs/row-1').filter(([, body]) => body !== undefined && JSON.parse(body).status === 'failed')).toEqual([]);
    expect(showSuccess).not.toHaveBeenCalledWith('Tokens refunded for the failed generation.');
    expect(showPersistentError).toHaveBeenCalledWith(expect.stringContaining('A refund has not been confirmed'), expect.anything());
    rowCompleted = true;
    await open('project-b');
    await open('project-a');
    await vi.waitFor(() => expect(skies()).toHaveLength(1));
    expect(theJob()?.status).toBe('completed');
  });

  it('accepts a later authoritative terminal hydration in the same open scene after deferral', async () => {
    let rowCompleted = false;
    useGenerationStore.setState({ durableCompletionEnabled: false, jobs: { 'live-row': {
      id: 'live-row', jobId: 'sky-1', dbId: 'row-1', type: 'skybox', prompt: 'two moons', status: 'pending', progress: 0,
      provider: 'meshy', createdAt: 0, projectId: 'project-a', usageId: 'use-1', durable: true,
    } } });
    server.mockImplementation((url, body) => {
      if (url === '/api/jobs?status=active') return Response.json({ jobs: [{
        id: 'row-1', providerJobId: 'sky-1', provider: 'meshy', type: 'skybox', prompt: 'two moons', status: 'completed',
        progress: 100, createdAt: '2026-12-01T00:00:00Z', tokenUsageId: 'use-1', parameters: { projectId: 'project-a', durable: true },
      }] });
      if (url === '/api/jobs/row-1' && body === undefined) return Response.json(rowCompleted
        ? { status: 'completed', resultUrl: SKY, resultMeta: null, errorMessage: null }
        : { status: 'processing', resultUrl: null, resultMeta: null, errorMessage: null });
      if (url.includes('/status')) return Response.json({ error: 'Provider unavailable' }, { status: 404 });
      if (url === '/api/generate/refund') return Response.json({ error: 'Unconfirmed claim' }, { status: 405 });
      return answer(url);
    });
    renderHook(() => useGenerationPolling());
    await vi.waitFor(() => expect(theJob()).toMatchObject({ status: 'pending', needsCompletionSync: true }));
    rowCompleted = true;
    await act(async () => { await useGenerationStore.getState().hydrateFromServer(); });
    await vi.waitFor(() => expect(skies()).toHaveLength(1));
    expect(theJob()).toMatchObject({ status: 'completed', needsCompletionSync: false });
    expect(calls('/api/jobs/row-1').filter(([, body]) => body !== undefined && JSON.parse(body).status === 'failed')).toEqual([]);
    expect(showSuccess).not.toHaveBeenCalledWith('Tokens refunded for the failed generation.');
  });

  it('arbitrates live-provider artifact failure before refunding when a saved completion wins', async () => {
    const liveUrl = 'https://cdn.example.com/live-expired.png';
    let rowCompleted = false;
    let unguardedRefund = false;
    useGenerationStore.setState({ durableCompletionEnabled: false, jobs: { 'live-row': {
      id: 'live-row', jobId: 'sky-1', dbId: 'row-1', type: 'skybox', prompt: 'two moons', status: 'pending', progress: 0,
      provider: 'meshy', createdAt: 0, projectId: 'project-a', usageId: 'use-1', durable: true,
    } } });
    server.mockImplementation((url, body) => {
      if (url === '/api/jobs/row-1' && body === undefined) return Response.json(rowCompleted
        ? { status: 'completed', resultUrl: SKY, resultMeta: null, errorMessage: null }
        : { status: 'processing', resultUrl: null, resultMeta: null, errorMessage: null });
      if (url.includes('/status')) return Response.json({ status: 'completed', progress: 100, resultUrl: liveUrl });
      if (url === liveUrl) return new Response('expired', { status: 404 });
      if (url === '/api/generate/refund') {
        rowCompleted = true;
        if (JSON.parse(body!).providerFailure === true) return Response.json({ error: 'saved result completed' }, { status: 409 });
        unguardedRefund = true;
        return Response.json({ success: true });
      }
      return answer(url);
    });
    renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(unguardedRefund).toBe(false);
    expect(calls('/api/generate/refund')[0][2]).toBe('PUT');
    expect(skies()).toHaveLength(1);
    expect(theJob()?.status).toBe('completed');
    expect(calls('/api/jobs/row-1').filter(([, body]) => body !== undefined && JSON.parse(body).status === 'failed')).toEqual([]);
    expect(showSuccess).not.toHaveBeenCalledWith('Tokens refunded for the failed generation.');
  });

  it('arbitrates a known no-charge durable row, rather than writing a failed status from an absent usage ID', async () => {
    let claimBody: unknown;
    useGenerationStore.setState({ durableCompletionEnabled: false, jobs: { 'live-row': {
      id: 'live-row', jobId: 'sky-1', dbId: 'row-1', type: 'skybox', prompt: 'two moons', status: 'pending', progress: 0,
      provider: 'meshy', createdAt: 0, projectId: 'project-a', durable: true,
    } } });
    server.mockImplementation((url, body) => {
      if (url === '/api/jobs/row-1' && body === undefined) return Response.json({ status: 'processing', resultUrl: null, resultMeta: null, errorMessage: null });
      if (url.includes('/status')) return Response.json({ error: 'Provider unavailable' }, { status: 404 });
      if (url === '/api/generate/refund') {
        claimBody = JSON.parse(body!);
        return Response.json({ success: true, claimed: true, refunded: false, status: 'failed' });
      }
      return answer(url);
    });
    renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(claimBody).toEqual({ usageId: null, providerFailure: true, generationJobId: 'row-1' });
    expect(calls('/api/generate/refund')[0][2]).toBe('PUT');
    expect(theJob()?.status).toBe('failed');
    expect(calls('/api/jobs/row-1').filter(([, body]) => body !== undefined && JSON.parse(body).status === 'failed')).toEqual([]);
    expect(showSuccess).not.toHaveBeenCalledWith('Tokens refunded for the failed generation.');
  });

  it('reflects a confirmed paid saved-row claim locally without a terminal PATCH', async () => {
    useGenerationStore.setState({ durableCompletionEnabled: false, jobs: { 'live-row': {
      id: 'live-row', jobId: 'sky-1', dbId: 'row-1', type: 'skybox', prompt: 'two moons', status: 'pending', progress: 0,
      provider: 'meshy', createdAt: 0, projectId: 'project-a', usageId: 'use-1', durable: true,
    } } });
    server.mockImplementation((url, body) => {
      if (url === '/api/jobs/row-1' && body === undefined) return Response.json({ status: 'processing', resultUrl: null, resultMeta: null, errorMessage: null });
      if (url.includes('/status')) return Response.json({ error: 'Provider unavailable' }, { status: 404 });
      if (url === '/api/generate/refund') return Response.json({ success: true, claimed: true, refunded: true, status: 'failed' });
      return answer(url);
    });
    renderHook(() => useGenerationPolling());
    await vi.waitFor(() => expect(theJob()?.status).toBe('failed'));
    expect(calls('/api/generate/refund')[0][2]).toBe('PUT');
    expect(calls('/api/jobs/row-1').filter(([, body]) => body !== undefined && JSON.parse(body).status === 'failed')).toEqual([]);
    expect(showSuccess).toHaveBeenCalledWith('Tokens refunded for the failed generation.');
  });

  it('keeps legacy artifact refund for an actual authoritative saved artifact that cannot be downloaded', async () => {
    useGenerationStore.setState({ durableCompletionEnabled: false, jobs: { 'live-row': {
      id: 'live-row', jobId: 'sky-1', dbId: 'row-1', type: 'skybox', prompt: 'two moons', status: 'downloading', progress: 100,
      provider: 'meshy', createdAt: 0, projectId: 'project-a', usageId: 'use-1', durable: true, needsCompletionSync: true,
    } } });
    server.mockImplementation((url, body) => {
      if (url === '/api/jobs/row-1' && body === undefined) return Response.json({ status: 'completed', resultUrl: SKY, resultMeta: null, errorMessage: null });
      if (url === SKY) return new Response('saved bytes missing', { status: 404 });
      if (url === '/api/generate/refund') return Response.json({ success: true });
      return answer(url);
    });
    renderHook(() => useGenerationPolling());
    await vi.waitFor(() => expect(theJob()?.status).toBe('failed'));
    expect(calls('/api/generate/refund')).toHaveLength(1);
    expect(calls('/api/generate/refund')[0][2]).toBe('POST');
    expect(JSON.parse(calls('/api/generate/refund')[0][1]!)).toEqual({ usageId: 'use-1' });
    expect(showSuccess).toHaveBeenCalledWith('Tokens refunded for the failed generation.');
    expect(skies()).toEqual([]);
  });

  it('prepares both texture maps before applying either across a project switch', async () => {
    const albedo = 'https://cdn.example.com/albedo.png';
    const normal = 'https://cdn.example.com/normal.png';
    let finishNormal!: () => void;
    const textures = () => engine.mock.calls.filter(([command]) => command === 'load_texture');
    useGenerationStore.setState({ jobs: { 'maps': {
      id: 'maps', jobId: 'maps-1', type: 'texture', prompt: 'rock', status: 'pending', progress: 0,
      provider: 'meshy', createdAt: 0, projectId: 'project-a', usageId: 'use-1', targetEntityId: 'material', autoPlace: true,
    } } });
    server.mockImplementation((url) => {
      if (url.includes('/status')) return Response.json({ status: 'completed', progress: 100, maps: { albedo, normal } });
      if (url === normal && calls(normal).length === 1) return new Promise((resolve) => { finishNormal = () => resolve(answer(SKY)); });
      if (url === albedo || url === normal) return answer(SKY);
      return answer(url);
    });
    renderHook(() => useGenerationPolling());
    await vi.waitFor(() => expect(calls(normal)).toHaveLength(1));
    expect(textures()).toEqual([]);
    await open('project-b');
    await act(async () => { finishNormal(); await vi.advanceTimersByTimeAsync(100); });
    expect(textures()).toEqual([]);
    expect(calls('/api/generate/refund')).toEqual([]);
    expect(theJob()?.status).toBe('pending');
    await open('project-a');
    await vi.waitFor(() => expect(textures()).toHaveLength(2));
    expect(textures().map(([, payload]) => payload.slot)).toEqual(['base_color', 'normal_map']);
    expect(theJob()?.status).toBe('completed');
  });

  it('waits for sprite sheet dimensions before applying a texture or sheet to the owning project', async () => {
    let finishDimensions!: () => void;
    let images = 0;
    const placements = () => engine.mock.calls.filter(([command]) => command === 'load_texture' || command === 'set_sprite_sheet');
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    try {
      URL.createObjectURL = vi.fn(() => 'blob:synthetic-sheet');
      URL.revokeObjectURL = vi.fn();
      vi.stubGlobal('Image', class {
        naturalWidth = 256;
        naturalHeight = 64;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_url: string) {
          if (++images === 1) finishDimensions = () => this.onload?.();
          else queueMicrotask(() => this.onload?.());
        }
      });
      useGenerationStore.setState({ jobs: { sheet: {
        id: 'sheet', jobId: 'sheet-1', type: 'sprite_sheet', prompt: 'walking', status: 'pending', progress: 0,
        provider: 'replicate', createdAt: 0, projectId: 'project-a', usageId: 'use-1', targetEntityId: 'sprite', autoPlace: true,
      } } });
      server.mockImplementation((url) => url.includes('/status')
        ? Response.json({ status: 'completed', progress: 100, resultUrl: SKY }) : answer(url));
      renderHook(() => useGenerationPolling());
      await vi.waitFor(() => expect(images).toBe(1));
      expect(placements()).toEqual([]);
      await open('project-b');
      await act(async () => { finishDimensions(); await vi.advanceTimersByTimeAsync(100); });
      expect(placements()).toEqual([]);
      expect(calls('/api/generate/refund')).toEqual([]);
      expect(theJob()?.status).toBe('pending');
      await open('project-a');
      await vi.waitFor(() => expect(placements().map(([command]) => command)).toEqual(['load_texture', 'set_sprite_sheet']));
      expect(theJob()?.status).toBe('completed');
    } finally {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    }
  });

  it('does not start a second poll while the original project status read remains in flight', async () => {
    let deliver!: () => void;
    server.mockImplementation((url) => url.includes('/status') && calls('/status').length === 1
      ? new Promise((resolve) => { deliver = () => resolve(answer(url)); })
      : answer(url));
    renderHook(() => useGenerationPolling());
    await startSky();
    await vi.waitFor(() => expect(calls('/status')).toHaveLength(1));
    await open('project-b');
    await open('project-a');
    expect(calls('/status')).toHaveLength(1);
    expect(skies()).toEqual([]);
    await act(async () => { deliver(); await vi.advanceTimersByTimeAsync(0); });
    await vi.waitFor(() => expect(skies()).toHaveLength(1));
    expect(theJob()?.status).toBe('completed');
  });

  it('retains the AI request owner if the provider POST answers in another project', async () => {
    let deliver!: () => void;
    server.mockImplementation((url) => url === '/api/generate/skybox'
      ? new Promise((resolve) => { deliver = () => resolve(Response.json({ jobId: 'sky-1', provider: 'meshy', usageId: 'use-1' })); })
      : answer(url));
    const pending = generationHandlers.generate_skybox({ prompt: 'two moons' }, { store: useEditorStore.getState(), dispatchCommand: engine });
    await vi.waitFor(() => expect(calls('/api/generate/skybox')).toHaveLength(1));
    await open('project-b');
    await act(async () => { deliver(); await pending; await vi.advanceTimersByTimeAsync(0); });
    expect(theJob()?.projectId).toBe('project-a');
    expect(JSON.parse(calls('/api/jobs')[0]![1]!).parameters.projectId).toBe('project-a');
    renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect(skies()).toEqual([]);
    expect(calls('/api/generate/refund')).toEqual([]);
    await open('project-a');
    await vi.waitFor(() => expect(skies()).toHaveLength(1));
    expect(theJob()?.status).toBe('completed');
  });

  it('checks ownership again after the download while the binary conversion is pending', async () => {
    let deliver!: () => void;
    const read = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementationOnce(function (this: FileReader) {
      deliver = () => {
        Object.defineProperty(this, 'result', { value: 'data:image/png;base64,c2t5' });
        this.dispatchEvent(new ProgressEvent('loadend'));
      };
    });
    try {
      renderHook(() => useGenerationPolling());
      await startSky();
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
      await open('project-b');
      await act(async () => { deliver(); await vi.advanceTimersByTimeAsync(0); });
      await vi.waitFor(() => expect(theJob()?.status).toBe('pending'));
      expect(skies()).toEqual([]);
      expect(calls('/api/generate/refund')).toEqual([]);
      expect(calls('/api/jobs/row-1').filter(([, body]) => body !== undefined && JSON.parse(body).imported === true)).toEqual([]);
      await open('project-a');
      await vi.waitFor(() => expect(skies()).toHaveLength(1));
      expect(theJob()?.status).toBe('completed');
    } finally {
      read.mockRestore();
    }
  });

  it('remembers its project over a reload', async () => {
    await startSky();
    const saved = JSON.parse(calls('/api/jobs')[0]![1]!);
    useGenerationStore.setState({ jobs: {} });
    openReady('project-b');
    server.mockImplementation((url) => (url === '/api/jobs?status=active'
      ? Response.json({ jobs: [{ ...saved, id: 'row-1', status: 'pending', progress: 0, createdAt: '2026-12-01T00:00:00Z' }] })
      : answer(url)));

    renderHook(() => useGenerationPolling());
    await act(async () => { await useGenerationStore.getState().hydrateFromServer(); });
    await open('project-b');
    expect(skies()).toEqual([]);

    await open('project-a');
    await vi.waitFor(() => expect(skies()).toHaveLength(1));
  });
});
