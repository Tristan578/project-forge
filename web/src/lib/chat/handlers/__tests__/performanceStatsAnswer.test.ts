/** @vitest-environment jsdom */
/** Correlated performance answers, using the real store and event handler. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handlePerformanceEvent } from '@/hooks/events/performanceEvents';
import { ENGINE_ANSWER_TIMEOUT_MS, offerEngineAnswer } from '@/lib/engine/engineAnswers';
import { DEFAULT_PERFORMANCE_STATS, usePerformanceStore } from '@/stores/performanceStore';
import { useEditorStore, setCommandDispatcher, getCommandDispatcher, setCommandBatchDispatcher, getCommandBatchDispatcher } from '@/stores/editorStore';
import { resetEngine } from '@/hooks/useEngine';
import { createMockStore } from './handlerTestUtils';
import { performanceHandlers } from '../performanceHandlers';

const ask = (dispatchCommand: (command: string, payload: unknown) => { success: boolean } | void) =>
  performanceHandlers.get_performance_stats({}, { store: createMockStore(), getCurrentStore: useEditorStore.getState, dispatchCommand });

function dispatch() {
  return vi.fn((_command: string, _payload: unknown) => ({ success: true }));
}
function requestId(mock: ReturnType<typeof dispatch>) {
  return (mock.mock.calls[0][1] as { requestId?: string }).requestId;
}

/** What the event hub does with a later-frame answer. */
function engineReports(triangleCount: number, id?: string, metricsAvailable = true): void {
  const payload = {
    requestId: id, metricsAvailable,
    fps: 3, frameTimeMs: 333, entityCount: 1000, triangleCount, drawCallEstimate: 900, wasmHeapBytes: 0, meshMemoryBytes: 1024 * 1024,
  };
  offerEngineAnswer('PERFORMANCE_STATS', payload);
  handlePerformanceEvent('PERFORMANCE_STATS', payload, vi.fn(), vi.fn() as never);
}

beforeEach(() => {
  vi.useFakeTimers();
  useEditorStore.setState({ projectId: 'test-project', projectRevision: 10, sceneOperationRevision: 20 });
  usePerformanceStore.setState({ stats: { ...DEFAULT_PERFORMANCE_STATS, fps: 58, triangleCount: 12, entityCount: 1 } });
});
afterEach(() => vi.useRealTimers());

describe('get_performance_stats', () => {
  it('ignores an earlier or panel answer and returns only the correlated frame', async () => {
    const d = dispatch();
    const answer = ask(d);
    const id = requestId(d);
    engineReports(77, 'other-request');
    engineReports(12_000, id);
    expect(await answer).toMatchObject({
      success: true,
      result: {
        stats: { triangleCount: 12_000, drawCalls: 900, entityCount: 1000, memoryUsage: 1, fps: 3 },
        fpsSource: 'engine-frame',
      },
    });
    expect(id).toEqual(expect.any(String));
  });

  it('does not cross-wire two concurrent requests with out-of-order responses', async () => {
    const a = dispatch(), b = dispatch();
    const first = ask(a), second = ask(b);
    engineReports(22, requestId(b));
    engineReports(11, requestId(a));
    expect(await first).toMatchObject({ success: true, result: { stats: { triangleCount: 11 } } });
    expect(await second).toMatchObject({ success: true, result: { stats: { triangleCount: 22 } } });
  });

  it('fails when the captured scene context changes before the matching reply', async () => {
    const d = dispatch(); const answer = ask(d);
    useEditorStore.setState({ sceneOperationRevision: 21 });
    engineReports(123, requestId(d));
    expect(await answer).toMatchObject({ success: false, error: expect.stringMatching(/scene|project/i) });
  });

  it.each(['raw', 'batch', 'raw alias', 'batch alias', 'reset', 'receipt', 'attach'] as const)('rejects a pending answer after %s replacement or reset', async (kind) => {
    const d = dispatch();
    setCommandDispatcher(() => ({ success: true }));
    setCommandBatchDispatcher(() => ({ success: true, results: [{ success: true }] }));
    const answer = ask(d);
    if (kind === 'raw') getCommandDispatcher()?.('new_scene', {});
    if (kind === 'batch') getCommandBatchDispatcher()?.([{ command: 'load_scene', payload: { json: '{}' } }]);
    if (kind === 'raw alias') getCommandDispatcher()?.('import_scene_json', { json: '{}' });
    if (kind === 'batch alias') getCommandBatchDispatcher()?.([{ command: 'import_scene_json', payload: { json: '{}' } }]);
    if (kind === 'reset') resetEngine();
    if (kind === 'receipt') useEditorStore.setState((s) => ({ sceneLoadCount: s.sceneLoadCount + 1 }));
    if (kind === 'attach') setCommandDispatcher(() => ({ success: true }));
    engineReports(123, requestId(d));
    expect(await answer).toMatchObject({ success: false });
  });

  it.each(['raw', 'batch', 'raw alias', 'batch alias'] as const)('retains the current answer after a clean %s refusal', async (kind) => {
    setCommandDispatcher(() => ({ success: false }));
    setCommandBatchDispatcher(() => ({ success: false, results: [{ success: false }] }));
    const d = dispatch(), answer = ask(d);
    if (kind === 'raw') getCommandDispatcher()?.('new_scene', {});
    else if (kind === 'batch') getCommandBatchDispatcher()?.([{ command: 'new_scene' }]);
    else if (kind === 'raw alias') getCommandDispatcher()?.('import_scene_json', { json: '{}' });
    else getCommandBatchDispatcher()?.([{ command: 'import_scene_json', payload: { json: '{}' } }]);
    engineReports(123, requestId(d));
    expect(await answer).toMatchObject({ success: true, result: { stats: { triangleCount: 123 } } });
  });

  it.each(['raw', 'batch', 'raw alias', 'batch alias'] as const)('retires a pending answer if %s threw after dispatch', async (kind) => {
    setCommandDispatcher(() => ({ success: false, threw: true }));
    setCommandBatchDispatcher(() => ({ success: false, threw: true, results: [] }));
    const d = dispatch(), answer = ask(d);
    if (kind === 'raw') getCommandDispatcher()?.('new_scene', {});
    else if (kind === 'batch') getCommandBatchDispatcher()?.([{ command: 'new_scene' }]);
    else if (kind === 'raw alias') getCommandDispatcher()?.('import_scene_json', { json: '{}' });
    else getCommandBatchDispatcher()?.([{ command: 'import_scene_json', payload: { json: '{}' } }]);
    engineReports(123, requestId(d));
    expect(await answer).toMatchObject({ success: false });
  });

  it('does not return zeroes from an unmeasured engine resource', async () => {
    const d = dispatch(); const answer = ask(d);
    engineReports(0, requestId(d), false);
    expect(await answer).toMatchObject({ success: false, error: expect.stringMatching(/not.*measur|unavailable/i) });
  });

  it('rejects malformed measurements bearing the correct request ID', async () => {
    const d = dispatch(); const answer = ask(d);
    offerEngineAnswer('PERFORMANCE_STATS', { requestId: requestId(d), metricsAvailable: true, fps: Number.NaN });
    expect(await answer).toMatchObject({ success: false, error: expect.stringContaining('invalid performance measurement') });
  });

  it('an untagged legacy event cannot satisfy a correlated pending request', async () => {
    const answer = ask(dispatch());
    engineReports(77);
    await vi.advanceTimersByTimeAsync(ENGINE_ANSWER_TIMEOUT_MS);
    expect(await answer).toMatchObject({ success: false, error: expect.stringContaining('did not send its numbers') });
  });

  it('accepts real measured zero triangles', async () => {
    const d = dispatch(); const answer = ask(d);
    engineReports(0, requestId(d));
    expect(await answer).toMatchObject({ success: true, result: { stats: { triangleCount: 0 } } });
  });

  it('fails with a reason when no answer comes, and gives no old numbers', async () => {
    const answer = ask(dispatch());
    await vi.advanceTimersByTimeAsync(ENGINE_ANSWER_TIMEOUT_MS);
    expect(await answer).toEqual({ success: false, error: expect.stringContaining('did not send its numbers') });
  });

  it('fails at once when the engine refuses the question', async () => {
    expect((await ask(() => ({ success: false }))).success).toBe(false);
  });

  it('does not dispatch while the tab is hidden', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    try {
      const d = dispatch();
      const answer = ask(d);
      expect(await answer).toMatchObject({ success: false });
      expect(d).not.toHaveBeenCalled();
    } finally { hidden.mockRestore(); }
  });
});
