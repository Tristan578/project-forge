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

const SKY = 'https://cdn.example.com/sky.png';
const engine = vi.fn();
const server = vi.fn<(url: string, body?: string) => Response | Promise<Response>>();
const open = (projectId: string) => act(async () => {
  useEditorStore.getState().setProjectId(projectId);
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
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => server(String(url), init?.body as string | undefined));
  setCommandDispatcher(engine);
  useGenerationStore.setState({ jobs: {}, durableCompletionEnabled: false });
  useEditorStore.setState({ projectId: 'project-a' });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  useEditorStore.setState({ projectId: null });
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
    useEditorStore.setState({ projectId: 'project-b' });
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
    useEditorStore.setState({ projectId: 'project-b' });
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
    useEditorStore.setState({ projectId: 'project-b' });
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
