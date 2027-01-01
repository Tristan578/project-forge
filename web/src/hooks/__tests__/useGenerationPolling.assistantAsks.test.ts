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
  const state = { projectId: null, setCustomSkybox, isEngineAttached: () => true };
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

  it('a job that was given up and refunded does not start again', async () => {
    useGenerationStore.getState().updateJob('job', { status: 'failed', error: 'Generation timed out' });
    expect((await ask()).result).toMatchObject({ status: 'processing' });
    expect(useGenerationStore.getState().jobs.job.status).toBe('failed');
  });
});
