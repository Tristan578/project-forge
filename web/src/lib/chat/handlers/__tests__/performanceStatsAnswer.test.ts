/** `get_performance_stats` with the real store and the real event handler. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handlePerformanceEvent } from '@/hooks/events/performanceEvents';
import { ENGINE_ANSWER_TIMEOUT_MS, offerEngineAnswer } from '@/lib/engine/engineAnswers';
import { DEFAULT_PERFORMANCE_STATS, usePerformanceStore } from '@/stores/performanceStore';
import { createMockStore } from './handlerTestUtils';
import { performanceHandlers } from '../performanceHandlers';

const ask = (dispatchCommand: () => { success: boolean } | void) =>
  performanceHandlers.get_performance_stats({}, { store: createMockStore(), dispatchCommand });

/** What `useEngineEvents` does with the event of a later frame. */
function engineReports(triangleCount: number): void {
  const payload = {
    fps: 3, frameTimeMs: 333, entityCount: 1000, triangleCount, drawCallEstimate: 900, wasmHeapBytes: 0, meshMemoryBytes: 1024 * 1024,
  };
  offerEngineAnswer('PERFORMANCE_STATS', payload);
  handlePerformanceEvent('PERFORMANCE_STATS', payload, vi.fn(), vi.fn() as never);
}

beforeEach(() => {
  vi.useFakeTimers();
  // From the scene that was open before. The profiler has measured the frame rate since.
  usePerformanceStore.setState({ stats: { ...DEFAULT_PERFORMANCE_STATS, fps: 58, triangleCount: 12, entityCount: 1 } });
});
afterEach(() => vi.useRealTimers());

describe('get_performance_stats', () => {
  it('gives the numbers that the engine sends for this question, with the measured frame rate', async () => {
    const answer = ask(() => ({ success: true }));
    engineReports(12_000);

    expect(await answer).toMatchObject({
      success: true,
      result: { stats: { triangleCount: 12_000, drawCalls: 900, entityCount: 1000, memoryUsage: 1, fps: 58 } },
    });
  });

  it('fails with a reason when no answer comes, and gives no old numbers', async () => {
    const answer = ask(() => ({ success: true }));
    await vi.advanceTimersByTimeAsync(ENGINE_ANSWER_TIMEOUT_MS);
    expect(await answer).toEqual({ success: false, error: expect.stringContaining('did not send its numbers') });
  });

  it('fails at once when the engine refuses the question', async () => {
    expect((await ask(() => ({ success: false }))).success).toBe(false);
  });
});
