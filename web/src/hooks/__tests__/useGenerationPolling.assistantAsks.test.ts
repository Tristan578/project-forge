/**
 * The assistant asks how a job is doing (`get_generation_status`) before the
 * poller has seen its end. Real store, real hook, real tool.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

const { setCustomSkybox } = vi.hoisted(() => ({ setCustomSkybox: vi.fn() }));

vi.mock('sonner', () => ({ toast: { warning: vi.fn() } }));
vi.mock('@/lib/monitoring/sentry-client', () => ({ captureException: vi.fn() }));
vi.mock('@/lib/toast', () => ({ showSuccess: vi.fn(), showPersistentError: vi.fn(), showInfo: vi.fn() }));
vi.mock('@/stores/editorStore', () => {
  const state = { projectId: null, setCustomSkybox };
  return { useEditorStore: Object.assign((select: (s: typeof state) => unknown) => select(state), { getState: () => state }) };
});
vi.mock('@/stores/userStore', () => ({
  useUserStore: { getState: () => ({ fetchBalance: vi.fn(async () => undefined) }) },
}));

import { generationHandlers } from '@/lib/chat/handlers/generationHandlers';
import type { ToolCallContext } from '@/lib/chat/handlers/types';
import { useGenerationStore } from '@/stores/generationStore';
import { useGenerationPolling } from '../useGenerationPolling';

describe('the assistant asks for the state of a job', () => {
  let answer: Record<string, unknown>;
  let refunds: number;

  beforeEach(() => {
    refunds = 0;
    setCustomSkybox.mockReset();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url);
      if (u.startsWith('/api/generate/skybox/status')) return Response.json(answer);
      if (u === '/api/generate/refund') refunds += 1;
      if (u === 'https://cdn.example.com/sky.png') return { ok: true, blob: async () => new Blob(['x']) } as Response;
      return Response.json({});
    });
    answer = { jobId: 'task-1', status: 'processing', progress: 40 };
    useGenerationStore.setState({ jobs: {} });
    useGenerationStore.getState().addJob({
      id: 'job', jobId: 'task-1', type: 'skybox', prompt: 'a red sky', status: 'pending', progress: 0,
      provider: 'meshy', createdAt: Date.now(), usageId: 'usage-1',
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useGenerationStore.setState({ jobs: {} });
  });

  const ask = () => act(() => generationHandlers.get_generation_status({ jobId: 'task-1' }, {} as ToolCallContext));

  it('a finished result still reaches the scene', async () => {
    answer = { jobId: 'task-1', status: 'completed', progress: 100, resultUrl: 'https://cdn.example.com/sky.png' };
    expect((await ask()).result).toMatchObject({ status: 'completed' });

    renderHook(() => useGenerationPolling());
    await waitFor(() => expect(setCustomSkybox).toHaveBeenCalledTimes(1));
    expect(useGenerationStore.getState().jobs.job.status).toBe('completed');
  });

  it('a failed job still gives its tokens back', async () => {
    answer = { jobId: 'task-1', status: 'failed', progress: 0, error: 'Skybox generation failed' };
    expect((await ask()).result).toMatchObject({ status: 'failed' });

    renderHook(() => useGenerationPolling());
    await waitFor(() => expect(refunds).toBe(1));
    expect(useGenerationStore.getState().jobs.job.status).toBe('failed');
  });

  describe('five minutes are over at the next look, as after a tab that slept', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    async function sleepUntil(end: Record<string, unknown>) {
      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      answer = { jobId: 'task-1', progress: 100, ...end };
      await ask();
      vi.setSystemTime(Date.now() + 5 * 60 * 1000);
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      // And it is settled: no further look, no second refund.
      await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
    }

    it('a result that is there is kept and not refunded', async () => {
      await sleepUntil({ status: 'completed', resultUrl: 'https://cdn.example.com/sky.png' });
      expect(useGenerationStore.getState().jobs.job).toMatchObject({ status: 'completed' });
      expect(setCustomSkybox).toHaveBeenCalledTimes(1);
      expect(refunds).toBe(0);
    });

    it('a job that still runs is given up and refunded once', async () => {
      await sleepUntil({ status: 'processing' });
      expect(useGenerationStore.getState().jobs.job).toMatchObject({ status: 'failed', error: expect.stringContaining('Generation timed out') });
      expect(refunds).toBe(1);
    });

    it('a last look without an answer does not hold the job for ever', async () => {
      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const answering = vi.mocked(fetch).getMockImplementation()!;
      const limit = new AbortController();
      const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
      vi.mocked(fetch).mockImplementation((url, init) => String(url).includes('/status')
        ? new Promise((_, reject) => { init?.signal?.addEventListener('abort', () => reject(new Error('no answer'))); })
        : answering(url, init));
      vi.setSystemTime(Date.now() + 5 * 60 * 1000);
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(timeout).toHaveBeenLastCalledWith(30_000);

      await act(async () => { limit.abort(); await vi.advanceTimersByTimeAsync(0); });
      expect(useGenerationStore.getState().jobs.job).toMatchObject({ status: 'failed' });
      expect(refunds).toBe(1);
      timeout.mockRestore();
    });

    it('a late answer does not end a job that was taken away and queued again', async () => {
      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const answering = vi.mocked(fetch).getMockImplementation()!;
      let answer = () => {};
      vi.mocked(fetch).mockImplementationOnce((url, init) => new Promise((resolve) => { answer = () => resolve(answering(url, init)); }));
      vi.setSystemTime(Date.now() + 5 * 60 * 1000);
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });

      const { jobs } = useGenerationStore.getState();
      await act(async () => { useGenerationStore.setState({ jobs: {} }); });
      await act(async () => { useGenerationStore.setState({ jobs }); });
      await act(async () => { answer(); await vi.advanceTimersByTimeAsync(0); });
      expect(useGenerationStore.getState().jobs.job).toMatchObject({ status: 'processing' });
      expect(refunds).toBe(0);
    });

    it('a job that has failed says why, and is refunded once', async () => {
      await sleepUntil({ status: 'failed', error: 'Skybox generation failed' });
      expect(useGenerationStore.getState().jobs.job).toMatchObject({ status: 'failed', error: 'Skybox generation failed' });
      expect(refunds).toBe(1);
    });
  });

  it('a job that was given up and refunded does not start again', async () => {
    useGenerationStore.getState().updateJob('job', { status: 'failed', error: 'Generation timed out' });
    expect((await ask()).result).toMatchObject({ status: 'processing' });
    expect(useGenerationStore.getState().jobs.job.status).toBe('failed');
  });
});
