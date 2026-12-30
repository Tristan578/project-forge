/**
 * Tests for useGenerationPolling hook — poll lifecycle, completion handling,
 * failure with refund, timeout after max polls, and cleanup.
 *
 * @vitest-environment jsdom
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useMusicArrangementStore } from '@/lib/music/arrangementStore';
import { createEmptyArrangement } from '@/lib/music/arrangementTypes';
import { postProcess } from '@/lib/generate/postProcess';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockUpdateJob = vi.fn();
const mockJobs: Record<string, Record<string, unknown>> = {};
/** Mirrors generationStore.durableCompletionEnabled for the DB-first fast path (#8892). */
const mockDurable = { enabled: false };
const {
  mockFetchBalance,
  mockShowSuccess,
  mockShowPersistentError,
  mockEnqueueFailedRefund,
  mockProcessFailedRefunds,
} = vi.hoisted(() => ({
  mockFetchBalance: vi.fn<() => Promise<void>>(),
  mockShowSuccess: vi.fn(),
  mockShowPersistentError: vi.fn(),
  mockEnqueueFailedRefund: vi.fn(),
  mockProcessFailedRefunds: vi.fn<() => Promise<void>>(),
}));

vi.mock('@/stores/generationStore', () => ({
  useGenerationStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) =>
      // Real Zustand hands the selector a fresh `jobs` object on every store
      // update, which is what makes the hook's `[jobs]` effect re-run. Returning
      // the mutable `mockJobs` map by reference froze those deps, so no test
      // could exercise a state transition after mount. Snapshot it per read.
      selector({ jobs: { ...mockJobs }, updateJob: mockUpdateJob }),
    {
      getState: () => ({ jobs: mockJobs, durableCompletionEnabled: mockDurable.enabled }),
    },
  ),
}));

const mockImportGltf = vi.fn();
const mockLoadTexture = vi.fn();
const mockSetCustomSkybox = vi.fn();
const mockImportAudio = vi.fn();
const mockSetAudio = vi.fn();
const mockSetSpriteSheet = vi.fn();
/** Per-entity sprite data, as the store's `sprites`: an entry marks a 2D sprite target. */
const mockSprites: Record<string, unknown> = {};

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: {
    getState: () => ({
      importGltf: mockImportGltf,
      loadTexture: mockLoadTexture,
      setCustomSkybox: mockSetCustomSkybox,
      importAudio: mockImportAudio,
      setAudio: mockSetAudio,
      setSpriteSheet: mockSetSpriteSheet,
      sprites: mockSprites,
      addAssetToRegistry: vi.fn(),
    }),
  },
}));

vi.mock('@/stores/userStore', () => ({
  useUserStore: {
    getState: () => ({ fetchBalance: mockFetchBalance }),
  },
}));

vi.mock('@/lib/toast', () => ({
  showSuccess: mockShowSuccess,
  showPersistentError: mockShowPersistentError,
  showInfo: vi.fn(),
}));

vi.mock('@/lib/utils/refundQueue', () => ({
  enqueueFailedRefund: mockEnqueueFailedRefund,
  processFailedRefunds: mockProcessFailedRefunds,
}));

vi.mock('@/lib/generate/postProcess', () => ({
  postProcess: vi.fn(() => ({
    warnings: [],
    metadata: { assetName: 'TestAsset' },
  })),
  inferSfxCategory: vi.fn(() => 'impact'),
}));

vi.mock('@/lib/generate/modelQuality', () => ({
  analyzeModelQuality: vi.fn(() => ({
    validFormat: true,
    fileSize: 1024,
    sizeCategory: 'small',
    estimatedTriangles: 500,
    polyBudget: 'low',
    primitiveCount: 1,
    materialCount: 1,
    warnings: [],
  })),
}));

vi.mock('@/lib/sprites/sheetImporter', () => ({
  detectGridDimensions: vi.fn((_w: number, _h: number) => ({
    columns: 4,
    rows: 1,
    frameWidth: 64,
    frameHeight: 64,
  })),
  sliceSheet: vi.fn((_w: number, _h: number, _rows: number, _cols: number) => [
    { index: 0, x: 0, y: 0, width: 64, height: 64 },
    { index: 1, x: 64, y: 0, width: 64, height: 64 },
    { index: 2, x: 128, y: 0, width: 64, height: 64 },
    { index: 3, x: 192, y: 0, width: 64, height: 64 },
  ]),
  buildSpriteSheetData: vi.fn((assetId: string) => ({
    assetId,
    sliceMode: { type: 'grid', columns: 4, rows: 1, tileSize: [64, 64], padding: [0, 0], offset: [0, 0] },
    frames: [
      { index: 0, x: 0, y: 0, width: 64, height: 64 },
      { index: 1, x: 64, y: 0, width: 64, height: 64 },
      { index: 2, x: 128, y: 0, width: 64, height: 64 },
      { index: 3, x: 192, y: 0, width: 64, height: 64 },
    ],
    clips: { idle: { name: 'idle', frames: [0, 1, 2, 3], frameDurations: { type: 'uniform', duration: 0.1 }, looping: true, pingPong: false } },
  })),
}));

import { useGenerationPolling } from '../useGenerationPolling';
import { handleMaterialEvent } from '../events/materialEvents';
import { handleAudioEvent } from '../events/audioEvents';
// The REAL asset slice, for the tests that drive the poller against the
// store's own answer when no engine is attached (#10396): no dispatcher is
// ever set in this file, which is exactly that state.
import { createAssetSlice, ENGINE_NOT_ATTACHED } from '@/stores/slices/assetSlice';
import { createSliceStore } from '@/stores/slices/__tests__/sliceTestTemplate';
// Imported, not retyped: the guidance sentence is the catalogue's, and a test
// that hardcoded it would pass while the two drifted apart.
import { RETRY_GUIDANCE } from '@/lib/generate/retryGuidance';
// The real 404 sentence the status routes send (#10262), so the terminal-404
// tests prove the route's wording is what reaches the person.
import { JOB_NOT_FOUND_MESSAGE, JOB_OWNERSHIP_UNAVAILABLE_MESSAGE } from '@/lib/generate/jobNotFound';

/** An event as the engine sends it, through the editor's own handlers. */
function engineSays(type: string, data: Record<string, unknown>) {
  const handled = handleMaterialEvent(type, data, vi.fn(), vi.fn()) || handleAudioEvent(type, data, vi.fn(), vi.fn());
  expect(handled).toBe(true);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeJob(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    jobId: `job-${id}`,
    type: 'model',
    prompt: 'Test prompt',
    status: 'processing',
    progress: 0,
    provider: 'meshy',
    createdAt: Date.now(),
    ...overrides,
  };
}

function mockFetchResponse(data: Record<string, unknown>, ok = true) {
  return vi.fn().mockResolvedValue({
    ok,
    status: ok ? 200 : 500,
    json: () => Promise.resolve(data),
    blob: () => Promise.resolve(new Blob(['test'], { type: 'application/octet-stream' })),
  });
}

describe('useGenerationPolling', () => {
  const OriginalFileReader = globalThis.FileReader;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mockFetchBalance.mockResolvedValue(undefined);
    mockProcessFailedRefunds.mockResolvedValue(undefined);
    // Clear jobs
    Object.keys(mockJobs).forEach(k => delete mockJobs[k]);
    Object.keys(mockSprites).forEach(k => delete mockSprites[k]);
    mockDurable.enabled = false;
  });

  afterEach(() => {
    globalThis.FileReader = OriginalFileReader;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  // ---------------------------------------------------------------------------
  // Basic lifecycle
  // ---------------------------------------------------------------------------
  it('reconciles the token balance after queued refunds are processed on mount', async () => {
    renderHook(() => useGenerationPolling());

    await act(async () => {
      await Promise.resolve();
    });

    expect(mockProcessFailedRefunds).toHaveBeenCalledTimes(1);
    expect(mockFetchBalance).toHaveBeenCalledTimes(1);
  });

  it('does not reconcile the token balance when queued-refund processing fails', async () => {
    const error = new Error('queue unavailable');
    mockProcessFailedRefunds.mockRejectedValueOnce(error);
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    renderHook(() => useGenerationPolling());
    await act(async () => {
      await Promise.resolve();
    });

    expect(mockFetchBalance).not.toHaveBeenCalled();
    expect(consoleSpy).toHaveBeenCalledWith('processFailedRefunds error:', error);
  });

  it('does not poll when no active jobs exist', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    renderHook(() => useGenerationPolling());

    act(() => { vi.advanceTimersByTime(10_000); });

    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('starts polling immediately for active jobs', async () => {
    mockJobs['j1'] = makeJob('j1');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      mockFetchResponse({ jobId: 'job-j1', status: 'processing', progress: 50 }),
    );

    renderHook(() => useGenerationPolling());

    // First poll is immediate
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/generate/model/status?jobId=job-j1'),
    );
    fetchSpy.mockRestore();
  });

  it('keeps the legacy 3-second cadence for non-durable jobs', async () => {
    mockJobs['legacy'] = makeJob('legacy', { durable: false });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      mockFetchResponse({ jobId: 'job-legacy', status: 'processing', progress: 10 }),
    );

    const { unmount } = renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(2_999); });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    unmount();
  });

  it('uses sparse 30-second safety reads for durable jobs', async () => {
    mockJobs['durable'] = makeJob('durable', { durable: true });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      mockFetchResponse({ jobId: 'job-durable', status: 'processing', progress: 10 }),
    );

    const { unmount } = renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(29_999); });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    await act(async () => { await vi.advanceTimersByTimeAsync(269_999); });
    expect(fetchSpy).toHaveBeenCalledTimes(10);
    unmount();
  });

  it('rechecks durable jobs when the window regains focus or becomes visible', async () => {
    mockJobs['durable'] = makeJob('durable', { durable: true });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      mockFetchResponse({ jobId: 'job-durable', status: 'processing', progress: 10 }),
    );
    const visibilitySpy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');

    const { unmount } = renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    visibilitySpy.mockRestore();
    unmount();
  });

  it('serializes interval and focus reads for the same durable job', async () => {
    mockJobs['durable'] = makeJob('durable', { durable: true });
    let resolveStatus!: (response: Response) => void;
    const pendingStatus = new Promise<Response>((resolve) => { resolveStatus = resolve; });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockReturnValue(pendingStatus);

    const { unmount } = renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveStatus(new Response(JSON.stringify({
        jobId: 'job-durable', status: 'processing', progress: 10,
      }), { status: 200 }));
      await pendingStatus;
    });
    unmount();
  });

  it('updates progress on processing response', async () => {
    mockJobs['j1'] = makeJob('j1');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      mockFetchResponse({ jobId: 'job-j1', status: 'processing', progress: 75 }),
    );

    renderHook(() => useGenerationPolling());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(mockUpdateJob).toHaveBeenCalledWith('j1', {
      status: 'processing',
      progress: 75,
    });
    fetchSpy.mockRestore();
  });

  // ---------------------------------------------------------------------------
  // Status endpoint routing
  // ---------------------------------------------------------------------------
  it('routes texture jobs to texture status endpoint', async () => {
    mockJobs['t1'] = makeJob('t1', { type: 'texture' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      mockFetchResponse({ jobId: 'job-t1', status: 'processing', progress: 0 }),
    );

    renderHook(() => useGenerationPolling());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/generate/texture/status'),
    );
    fetchSpy.mockRestore();
  });

  it('routes skybox jobs to skybox status endpoint', async () => {
    mockJobs['s1'] = makeJob('s1', { type: 'skybox' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      mockFetchResponse({ jobId: 'job-s1', status: 'processing', progress: 0 }),
    );

    renderHook(() => useGenerationPolling());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/generate/skybox/status'),
    );
    fetchSpy.mockRestore();
  });

  it('routes music jobs to music status endpoint', async () => {
    mockJobs['m1'] = makeJob('m1', { type: 'music' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      mockFetchResponse({ jobId: 'job-m1', status: 'processing', progress: 0 }),
    );

    renderHook(() => useGenerationPolling());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/generate/music/status'),
    );
    fetchSpy.mockRestore();
  });

  it('routes sprite jobs to sprite status endpoint', async () => {
    mockJobs['sp1'] = makeJob('sp1', { type: 'sprite' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      mockFetchResponse({ jobId: 'job-sp1', status: 'processing', progress: 0 }),
    );

    renderHook(() => useGenerationPolling());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/generate/sprite/status'),
    );
    fetchSpy.mockRestore();
  });

  it('routes sprite_sheet jobs to sprite-sheet status endpoint', async () => {
    mockJobs['ss1'] = makeJob('ss1', { type: 'sprite_sheet' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      mockFetchResponse({ jobId: 'job-ss1', status: 'processing', progress: 0 }),
    );

    renderHook(() => useGenerationPolling());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/generate/sprite-sheet/status'),
    );
    fetchSpy.mockRestore();
  });

  it('routes tileset jobs to tileset-gen status endpoint', async () => {
    mockJobs['ts1'] = makeJob('ts1', { type: 'tileset' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      mockFetchResponse({ jobId: 'job-ts1', status: 'processing', progress: 0 }),
    );

    renderHook(() => useGenerationPolling());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/generate/tileset-gen/status'),
    );
    fetchSpy.mockRestore();
  });

  // ---------------------------------------------------------------------------
  // Failure handling
  // ---------------------------------------------------------------------------
  it('marks job as failed and triggers refund on failed status', async () => {
    mockJobs['f1'] = makeJob('f1', { usageId: 'usage-f1' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (typeof url === 'string' && url.includes('refund')) {
        return new Response('{}', { status: 200 });
      }
      return {
        ok: true,
        json: () => Promise.resolve({
          jobId: 'job-f1',
          status: 'failed',
          error: 'Provider error',
          progress: 0,
        }),
      } as Response;
    });

    renderHook(() => useGenerationPolling());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(mockUpdateJob).toHaveBeenCalledWith('f1', {
      status: 'failed',
      error: 'Provider error',
    });

    // Should trigger refund
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/generate/refund',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('usage-f1'),
      }),
    );
    expect(mockFetchBalance).toHaveBeenCalledTimes(2); // mount reconciliation + refund
    expect(mockShowSuccess).toHaveBeenCalledOnce();
    expect(mockShowSuccess).toHaveBeenCalledWith('Tokens refunded for the failed generation.');
    fetchSpy.mockRestore();
  });

  it('uses default error message when provider gives none', async () => {
    mockJobs['f2'] = makeJob('f2');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({
      ok: true,
      json: () => Promise.resolve({
        jobId: 'job-f2',
        status: 'failed',
        progress: 0,
      }),
    } as Response));

    renderHook(() => useGenerationPolling());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(mockUpdateJob).toHaveBeenCalledWith('f2', {
      status: 'failed',
      error: `Generation failed. ${RETRY_GUIDANCE}`,
    });
  });

  // ---------------------------------------------------------------------------
  // Completion-path failures must still refund (#8757 invariant, client side)
  // ---------------------------------------------------------------------------
  it('refunds and fails a completed texture job whose maps are an empty object', async () => {
    // Defense-in-depth: the status route now maps empty maps to `failed`, but the
    // poller must also reject a truthy-but-empty `{}` rather than silently completing
    // with zero textures applied. A `completed` with `maps: {}` must refund.
    mockJobs['te1'] = makeJob('te1', {
      type: 'texture',
      usageId: 'usage-te1',
      entityId: 'ent-te1',
      autoPlace: true,
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const urlStr = typeof url === 'string' ? url : (url as Request).url;
      if (urlStr.includes('refund')) {
        return new Response('{}', { status: 200 });
      }
      return {
        ok: true,
        json: () => Promise.resolve({
          jobId: 'job-te1',
          status: 'completed',
          progress: 100,
          maps: {},
        }),
      } as Response;
    });

    renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    // No textures should have been applied from an empty map set
    expect(mockLoadTexture).not.toHaveBeenCalled();
    // The job must end failed with the missing-maps error...
    expect(mockUpdateJob).toHaveBeenCalledWith('te1', {
      status: 'failed',
      error: 'No texture maps',
    });
    // ...and the user must be refunded (this is the path that used to silently
    // mark completed with no refund).
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/generate/refund',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('usage-te1'),
      }),
    );
    fetchSpy.mockRestore();
  });

  it('refunds a completed job whose artifact download fails', async () => {
    // A status route can legitimately report `completed` and the artifact URL can
    // still 404/500 at download time. Before, handleCompletion's catch marked the job
    // failed WITHOUT refunding — charging the user for a result they never got. The
    // catch must now refund regardless of which completion step threw.
    mockJobs['dl1'] = makeJob('dl1', {
      type: 'model',
      usageId: 'usage-dl1',
      autoPlace: true,
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const urlStr = typeof url === 'string' ? url : (url as Request).url;
      if (urlStr.includes('refund')) {
        return new Response('{}', { status: 200 });
      }
      if (urlStr.includes('/status')) {
        return {
          ok: true,
          json: () => Promise.resolve({
            jobId: 'job-dl1',
            status: 'completed',
            progress: 100,
            resultUrl: 'https://example.com/model.glb',
          }),
        } as Response;
      }
      // The artifact download itself fails (e.g. expired signed URL).
      return { ok: false, status: 404 } as Response;
    });

    renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    // Failed because the download threw...
    expect(mockUpdateJob).toHaveBeenCalledWith('dl1', expect.objectContaining({
      status: 'failed',
    }));
    // ...and refunded so the user is not charged for an undeliverable result.
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/generate/refund',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('usage-dl1'),
      }),
    );
    fetchSpy.mockRestore();
  });

  it('toasts FIXED text for an internal diagnostic while the store keeps the real one', async () => {
    // `failJob`'s `userFacing: false` branch IS the review finding its docblock
    // says was fixed — 'No result URL', 'No texture maps' and 'Downloaded file
    // is not a valid GLB model' being promoted from a closed-by-default
    // dropdown to the primary user-facing channel. Nothing covered that branch,
    // so a regression that passed `err.message` straight through would have
    // left the suite green (lessons-learned #11).
    const FIXED =
      'That generation could not be finished. Your tokens have been refunded — try again, or pick a different style.';
    mockJobs['dl2'] = makeJob('dl2', { type: 'model', usageId: 'usage-dl2', autoPlace: true });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const urlStr = typeof url === 'string' ? url : (url as Request).url;
      if (urlStr.includes('refund')) return new Response('{}', { status: 200 });
      if (urlStr.includes('/status')) {
        return {
          ok: true,
          json: () => Promise.resolve({
            jobId: 'job-dl2',
            status: 'completed',
            progress: 100,
            resultUrl: 'https://example.com/model.glb',
          }),
        } as Response;
      }
      return { ok: false, status: 404 } as Response;
    });

    renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    // The refund really did succeed here — the job carries a usageId and the
    // refund fetch returns 200 — which is the ONLY case in which this sentence
    // is true. The two cases in which it is NOT are covered immediately below.
    expect(mockShowPersistentError).toHaveBeenCalledWith(FIXED, {
      id: `generation-failed:${FIXED}`,
    });

    // The store still carries the real diagnostic — the dropdown and any bug
    // report show what actually happened...
    const failCall = mockUpdateJob.mock.calls.find(
      (c: unknown[]) => c[0] === 'dl2' && (c[1] as Record<string, unknown>).status === 'failed',
    );
    expect(failCall).toBeDefined();
    const stored = (failCall as unknown[])[1] as { error: string };
    expect(typeof stored.error).toBe('string');
    expect(stored.error.length).toBeGreaterThan(0);
    expect(stored.error).not.toBe(FIXED);
    // ...and it never reached the toast, which is the whole point.
    const toasted = mockShowPersistentError.mock.calls.map((c: unknown[]) => c[0]);
    expect(toasted).not.toContain(stored.error);
    fetchSpy.mockRestore();
  });

  /**
   * THE REFUND PROMISE, on the two paths where it was false.
   *
   * The sentence above was hardcoded, from a call site that runs after
   * `triggerRefund` — which returns without refunding when the job has no
   * `usageId` (BYOK and cache-hit jobs, never charged tokens), and which on
   * failure only queues the refund for a FUTURE session. Both told the user, in
   * an indefinite red toast, that money had already come back. The old test
   * exercised only `usageId: 'usage-dl2'` with the refund returning 200 and
   * pinned the sentence verbatim, so the false promise was locked in as
   * expected behaviour and neither branch was reachable by any assertion.
   */
  const NO_REFUND_CLAIM =
    'That generation could not be finished. Try again, or pick a different style.';

  it('does NOT promise a refund for a job that was never charged tokens (BYOK / cache hit)', async () => {
    // No usageId: `triggerRefund` returns immediately, nothing is refunded, and
    // nothing was charged either.
    mockJobs['byok1'] = makeJob('byok1', { type: 'model', autoPlace: true });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const urlStr = typeof url === 'string' ? url : (url as Request).url;
      if (urlStr.includes('/status')) {
        return {
          ok: true,
          json: () => Promise.resolve({
            jobId: 'job-byok1',
            status: 'completed',
            progress: 100,
            resultUrl: 'https://example.com/model.glb',
          }),
        } as Response;
      }
      return { ok: false, status: 404 } as Response;
    });

    renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    expect(mockShowPersistentError).toHaveBeenCalledWith(NO_REFUND_CLAIM, {
      id: `generation-failed:${NO_REFUND_CLAIM}`,
    });
    // The claim is absent, not merely different.
    const toasted = mockShowPersistentError.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(toasted.some((t) => t.includes('have been refunded'))).toBe(false);
    // ...and no refund was even attempted, which is why claiming one was wrong.
    expect(fetchSpy).not.toHaveBeenCalledWith('/api/generate/refund', expect.anything());
    fetchSpy.mockRestore();
  });

  it('does NOT promise a refund when the refund API failed and was queued for a later session', async () => {
    mockJobs['rf1'] = makeJob('rf1', { type: 'model', usageId: 'usage-rf1', autoPlace: true });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const urlStr = typeof url === 'string' ? url : (url as Request).url;
      if (urlStr.includes('refund')) return { ok: false, status: 500 } as Response;
      if (urlStr.includes('/status')) {
        return {
          ok: true,
          json: () => Promise.resolve({
            jobId: 'job-rf1',
            status: 'completed',
            progress: 100,
            resultUrl: 'https://example.com/model.glb',
          }),
        } as Response;
      }
      return { ok: false, status: 404 } as Response;
    });

    renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });

    expect(mockEnqueueFailedRefund).toHaveBeenCalled();
    expect(mockShowPersistentError).toHaveBeenCalledWith(NO_REFUND_CLAIM, {
      id: `generation-failed:${NO_REFUND_CLAIM}`,
    });
    const toasted = mockShowPersistentError.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(toasted.some((t) => t.includes('have been refunded'))).toBe(false);
    fetchSpy.mockRestore();
  });

  it('dedupes N concurrent failures with the SAME message into one toast id', async () => {
    // The previous id was `generation-failed-${jobId}`, so N concurrent jobs had
    // N DISTINCT keys and still stacked N indefinite red toasts — the exact
    // outcome the id was added to prevent, with a docblock claiming otherwise
    // and a test asserting only the literal key (lessons-learned #11).
    // `toast.ts` states the mechanism: an id collapses failures that produce the
    // same MESSAGE, so the key has to be message-derived.
    mockJobs['b1'] = makeJob('b1', { type: 'model', autoPlace: true });
    mockJobs['b2'] = makeJob('b2', { type: 'model', autoPlace: true });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const urlStr = typeof url === 'string' ? url : (url as Request).url;
      if (urlStr.includes('/status')) {
        return {
          ok: true,
          json: () => Promise.resolve({
            jobId: 'job-b',
            status: 'completed',
            progress: 100,
            resultUrl: 'https://example.com/model.glb',
          }),
        } as Response;
      }
      return { ok: false, status: 404 } as Response;
    });

    renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    const ids = mockShowPersistentError.mock.calls.map(
      (c: unknown[]) => (c[1] as { id?: string } | undefined)?.id,
    );
    // Non-vacuous: both jobs really did fail and really did toast.
    expect(ids.length).toBeGreaterThanOrEqual(2);
    expect(new Set(ids).size).toBe(1);
    fetchSpy.mockRestore();
  });

  // ---------------------------------------------------------------------------
  // triggerRefund :460 guard — pins both sides of `if (!job?.usageId) return`
  // ---------------------------------------------------------------------------
  it('triggers refund with usageId when a job exhausts MAX_POLL_COUNT', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (typeof url === 'string' && url.includes('refund')) {
        return new Response('{}', { status: 200 });
      }
      return {
        ok: true,
        json: () => Promise.resolve({ jobId: 'job-rg1', status: 'processing', progress: 50 }),
      } as Response;
    });

    mockJobs['rg1'] = makeJob('rg1', { usageId: 'usage-rg1' });
    renderHook(() => useGenerationPolling());

    for (let i = 0; i < 101; i++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    }

    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/generate/refund',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('usage-rg1'),
      }),
    );
    expect(mockFetchBalance).toHaveBeenCalledTimes(2); // mount reconciliation + refund
    expect(mockShowSuccess).toHaveBeenCalledOnce();
    fetchSpy.mockRestore();
  });

  it('does not trigger refund when a job without usageId exhausts MAX_POLL_COUNT', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({
      ok: true,
      json: () => Promise.resolve({ jobId: 'job-rg2', status: 'processing', progress: 50 }),
    } as Response));

    mockJobs['rg2'] = makeJob('rg2'); // no usageId
    renderHook(() => useGenerationPolling());

    for (let i = 0; i < 101; i++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    }

    const refundCalls = fetchSpy.mock.calls.filter(
      (c) => typeof c[0] === 'string' && (c[0] as string).includes('refund'),
    );
    expect(refundCalls).toHaveLength(0);
    expect(mockShowSuccess).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('queues an exhausted refund without showing a false success confirmation', async () => {
    mockJobs['rf1'] = makeJob('rf1', { usageId: 'usage-rf1' });
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (typeof url === 'string' && url.includes('refund')) {
        return new Response('{}', { status: 500 });
      }
      return {
        ok: true,
        json: () => Promise.resolve({
          jobId: 'job-rf1',
          status: 'failed',
          error: 'Provider error',
          progress: 0,
        }),
      } as Response;
    });

    renderHook(() => useGenerationPolling());
    await act(async () => {
      // Let the immediate status poll reach the first refund attempt before
      // advancing the backoff clock; otherwise the async poll may not have
      // scheduled its first timer yet when a busy full-suite runner advances.
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/generate/refund',
      expect.objectContaining({ method: 'POST' }),
    );
    await act(async () => {
      // Jitter can stretch the 500 + 1,000 ms backoff to 1,875 ms. Stay below
      // the 3-second polling interval while crossing the true worst case.
      await vi.advanceTimersByTimeAsync(2_000);
    });

    expect(mockFetchBalance).toHaveBeenCalledTimes(1); // mount reconciliation only
    expect(mockShowSuccess).not.toHaveBeenCalled();
    expect(mockEnqueueFailedRefund).toHaveBeenCalledTimes(1);
    expect(mockEnqueueFailedRefund).toHaveBeenCalledWith(expect.objectContaining({
      jobId: 'usage-rf1',
    }));
    expect(consoleSpy).toHaveBeenCalledWith(
      'Token refund failed after retries — queuing for next session:',
      expect.any(Error),
    );
  });

  // ---------------------------------------------------------------------------
  // Timeout (max polls)
  // ---------------------------------------------------------------------------
  it('times out after MAX_POLL_COUNT (100) polls', async () => {
    mockJobs['t1'] = makeJob('t1', { usageId: 'usage-t1' });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (typeof url === 'string' && url.includes('refund')) {
        return new Response('{}', { status: 200 });
      }
      return {
        ok: true,
        json: () => Promise.resolve({
          jobId: 'job-t1',
          status: 'processing',
          progress: 50,
        }),
      } as Response;
    });

    renderHook(() => useGenerationPolling());

    // The legacy loop retains its five-minute overall timeout.
    for (let i = 0; i < 101; i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
    }

    // The FALLBACK sentence, with a next step attached. This is the common
    // timeout case, not an edge one — `lastStatusErrorRef` is cleared on every
    // successful poll, so an ordinary slow provider that never reaches a
    // terminal state lands here. Before, it produced an indefinite red toast
    // reading 'Generation timed out' and nothing else, which is precisely the
    // defect `retryGuidance.ts` was added in this change to fix.
    const failCall = mockUpdateJob.mock.calls.find(
      (c: unknown[]) =>
        (c[1] as Record<string, unknown>).error === `Generation timed out. ${RETRY_GUIDANCE}`,
    );
    expect(failCall).toBeDefined();
    expect(mockShowPersistentError).toHaveBeenCalledWith(
      `Generation timed out. ${RETRY_GUIDANCE}`,
      expect.anything(),
    );
  });

  it('attaches the next step to the bare provider-failure fallback too', async () => {
    // The `status: 'failed'` branch with no `error` from the provider. Same
    // reasoning as the timeout fallback: a terminal red toast naming a
    // condition and nothing to do about it.
    mockJobs['gf1'] = makeJob('gf1', { usageId: 'usage-gf1' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (typeof url === 'string' && url.includes('refund')) {
        return new Response('{}', { status: 200 });
      }
      return {
        ok: true,
        status: 200,
        json: () => Promise.resolve({ jobId: 'job-gf1', status: 'failed' }),
      } as Response;
    });

    renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });

    expect(mockShowPersistentError).toHaveBeenCalledWith(
      `Generation failed. ${RETRY_GUIDANCE}`,
      expect.anything(),
    );
    fetchSpy.mockRestore();
  });

  it('surfaces the status route message when the job gives up (#9736)', async () => {
    // The eight status routes were given sentences written for the user, and
    // nobody ever saw one: this poller threw on `!response.ok` before reading
    // the body, so a route returning 500 for five minutes produced a stalled
    // progress bar and then the bare 'Generation timed out'.
    const ROUTE_MESSAGE = 'Could not read the 3D Model generation status. Please try again.';
    mockJobs['t2'] = makeJob('t2', { usageId: 'usage-t2' });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (typeof url === 'string' && url.includes('refund')) {
        return new Response('{}', { status: 200 });
      }
      return {
        ok: false,
        status: 500,
        json: () => Promise.resolve({ error: ROUTE_MESSAGE }),
      } as Response;
    });

    renderHook(() => useGenerationPolling());

    for (let i = 0; i < 101; i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
    }

    const failCall = mockUpdateJob.mock.calls.find(
      (c: unknown[]) => (c[1] as Record<string, unknown>).error === ROUTE_MESSAGE,
    );
    expect(failCall).toBeDefined();

    // Writing it to the store is not showing it. `GenerationStatus` renders
    // only while a job is pending/processing/downloading, so marking the last
    // job failed unmounts the sole renderer at the instant the message is
    // written — the sentence reached the store and nobody else. The toast is
    // what makes it arrive.
    // Persistent, not the 4 s default: this is terminal, on a job that ran in
    // the background for up to five minutes, and once the toast expires no
    // surface renders `job.error` at all. Keyed by the MESSAGE, so N concurrent
    // timeouts collapse into one toast — the job id did not, because N jobs
    // produce N distinct keys.
    expect(mockShowPersistentError).toHaveBeenCalledWith(ROUTE_MESSAGE, {
      id: `generation-failed:${ROUTE_MESSAGE}`,
    });
  });

  // The tier gate (#7715) and the auth layer write a CODE in `error` and the
  // sentence in `message`. The existing-shape body (sentence in `error`) is
  // pinned by the test above; these two pin the other shape.
  async function giveUpWith(body: unknown): Promise<void> {
    mockJobs['t3'] = makeJob('t3', { usageId: 'usage-t3' });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (typeof url === 'string' && url.includes('refund')) {
        return new Response('{}', { status: 200 });
      }
      return { ok: false, status: 403, json: () => Promise.resolve(body) } as Response;
    });
    renderHook(() => useGenerationPolling());
    for (let i = 0; i < 101; i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
    }
  }

  function failureTexts(): string[] {
    const stored = mockUpdateJob.mock.calls
      .map((c: unknown[]) => (c[1] as Record<string, unknown>).error)
      .filter((e): e is string => typeof e === 'string');
    const toasted = mockShowPersistentError.mock.calls.map((c: unknown[]) => c[0] as string);
    return [...stored, ...toasted];
  }

  it('surfaces the sentence in `message`, not the code in `error`, when the status route refuses on tier', async () => {
    const SENTENCE = 'This feature requires the Starter plan';
    await giveUpWith({ error: 'TIER_REQUIRED', message: SENTENCE, currentTier: 'starter', requiredTier: 'hobbyist' });

    expect(mockShowPersistentError).toHaveBeenCalledWith(SENTENCE, { id: `generation-failed:${SENTENCE}` });
    const texts = failureTexts();
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.some((t) => t.includes('TIER_REQUIRED'))).toBe(false);
  });

  it('never shows a bare code when the body carries no sentence at all', async () => {
    await giveUpWith({ error: 'TIER_REQUIRED' });

    const expected = `Generation timed out. ${RETRY_GUIDANCE}`;
    expect(mockShowPersistentError).toHaveBeenCalledWith(expected, { id: `generation-failed:${expected}` });
    const texts = failureTexts();
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.some((t) => t.includes('TIER_REQUIRED'))).toBe(false);
  });

  it('toasts the provider failure reason when the status route reports failed', async () => {
    const PROVIDER_MESSAGE = 'The 3D model provider rejected the prompt.';
    mockJobs['t3'] = makeJob('t3', { usageId: 'usage-t3' });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (typeof url === 'string' && url.includes('refund')) {
        return new Response('{}', { status: 200 });
      }
      return {
        ok: true,
        status: 200,
        json: () => Promise.resolve({ jobId: 'job-t3', status: 'failed', error: PROVIDER_MESSAGE }),
      } as Response;
    });

    renderHook(() => useGenerationPolling());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });

    expect(mockShowPersistentError).toHaveBeenCalledWith(PROVIDER_MESSAGE, {
      id: `generation-failed:${PROVIDER_MESSAGE}`,
    });
  });

  // ---------------------------------------------------------------------------
  // Skybox completion — verifies the generated image is forwarded to the engine
  // ---------------------------------------------------------------------------
  it('applies completed skybox to the scene via setCustomSkybox', async () => {
    mockJobs['sky1'] = makeJob('sky1', { type: 'skybox' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const urlStr = typeof url === 'string' ? url : (url as Request).url;
      if (urlStr.includes('/api/generate/skybox/status')) {
        return {
          ok: true,
          json: () => Promise.resolve({
            jobId: 'job-sky1',
            status: 'completed',
            progress: 100,
            resultUrl: 'https://example.com/skybox.png',
          }),
        } as Response;
      }
      // resultUrl download
      return {
        ok: true,
        blob: () => Promise.resolve(new Blob(['fake-png-data'], { type: 'image/png' })),
      } as Response;
    });

    // Mock FileReader for blobToBase64
    const mockReadAsDataURL = vi.fn();
    const origFileReader = globalThis.FileReader;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (globalThis as any).FileReader = class {
      onloadend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      result = 'data:image/png;base64,AAAA';
      readAsDataURL = mockReadAsDataURL.mockImplementation(function (this: { onloadend: (() => void) | null }) {
        if (this.onloadend) this.onloadend();
      });
    };

    renderHook(() => useGenerationPolling());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    // Should have called setCustomSkybox with the asset ID and base64 data
    expect(mockSetCustomSkybox).toHaveBeenCalledWith(
      expect.stringContaining('generated_skybox_sky1'),
      'data:image/png;base64,AAAA',
    );

    // Should mark as completed
    expect(mockUpdateJob).toHaveBeenCalledWith('sky1', expect.objectContaining({
      status: 'completed',
      resultUrl: 'https://example.com/skybox.png',
    }));

    fetchSpy.mockRestore();
    globalThis.FileReader = origFileReader;
  });

  // ---------------------------------------------------------------------------
  // HTTP error handling
  // ---------------------------------------------------------------------------
  it('continues polling on HTTP error (non-ok response)', async () => {
    mockJobs['h1'] = makeJob('h1');
    let callCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      callCount++;
      if (callCount === 1) {
        return { ok: false, status: 500 } as Response;
      }
      return {
        ok: true,
        json: () => Promise.resolve({
          jobId: 'job-h1', status: 'processing', progress: 25,
        }),
      } as Response;
    });

    renderHook(() => useGenerationPolling());

    // First poll (error)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    // Second poll (success) after interval
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });

    expect(mockUpdateJob).toHaveBeenCalledWith('h1', {
      status: 'processing',
      progress: 25,
    });
  });

  // ---------------------------------------------------------------------------
  // 404 from a status route is TERMINAL (#10262)
  //
  // The only 404 a status route sends is its ownership refusal: the polled job
  // id is not bound to this account. Nothing about polling again changes that,
  // and the two legitimate owners who hit it (a job in flight when the
  // ownership table shipped; a job whose bind write failed) were, before this,
  // indistinguishable from a transient 500 — retried every 3 s for five
  // minutes, then refunded with the raw string in an indefinite toast.
  // ---------------------------------------------------------------------------
  it('stops polling and refunds on the FIRST 404 from a status route, showing the route sentence', async () => {
    mockJobs['nf1'] = makeJob('nf1', { usageId: 'usage-nf1' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (typeof url === 'string' && url.includes('refund')) {
        return new Response('{}', { status: 200 });
      }
      return {
        ok: false,
        status: 404,
        json: () => Promise.resolve({ error: JOB_NOT_FOUND_MESSAGE }),
      } as Response;
    });

    renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    // Refunded immediately — not after the five-minute cap.
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/generate/refund',
      expect.objectContaining({ method: 'POST', body: expect.stringContaining('usage-nf1') }),
    );
    // Failed with the route's own sentence, verbatim, in the store and the toast.
    expect(mockUpdateJob).toHaveBeenCalledWith('nf1', { status: 'failed', error: JOB_NOT_FOUND_MESSAGE });
    expect(mockShowPersistentError).toHaveBeenCalledWith(JOB_NOT_FOUND_MESSAGE, {
      id: `generation-failed:${JOB_NOT_FOUND_MESSAGE}`,
    });

    // And polling STOPPED: several more intervals produce no further status read.
    const statusReads = () =>
      fetchSpy.mock.calls.filter((c) => typeof c[0] === 'string' && (c[0] as string).includes('/status')).length;
    expect(statusReads()).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(3000 * 5); });
    expect(statusReads()).toBe(1);
    fetchSpy.mockRestore();
  });

  it('uses the routes\' own not-found sentence as the 404 fallback when the body carries none', async () => {
    // A 404 whose body is not a status-route JSON (an HTML error page, an
    // empty body) still ends the job, with the SAME constant the routes send —
    // not the prompt-oriented RETRY_GUIDANCE suffix, and never a bare code.
    mockJobs['nf2'] = makeJob('nf2', { usageId: 'usage-nf2' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (typeof url === 'string' && url.includes('refund')) {
        return new Response('{}', { status: 200 });
      }
      return { ok: false, status: 404, json: () => Promise.reject(new Error('not json')) } as Response;
    });

    renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    const expected = JOB_NOT_FOUND_MESSAGE;
    expect(expected).not.toContain(RETRY_GUIDANCE);
    expect(mockUpdateJob).toHaveBeenCalledWith('nf2', { status: 'failed', error: expected });
    expect(mockShowPersistentError).toHaveBeenCalledWith(expected, { id: `generation-failed:${expected}` });
    expect(fetchSpy).toHaveBeenCalledWith('/api/generate/refund', expect.objectContaining({ method: 'POST' }));
    fetchSpy.mockRestore();
  });

  it('still treats a 500 as transient — only 404 is terminal', async () => {
    // Guards the boundary of the new branch: a 500 with the same body shape
    // must keep polling exactly as before (#9736), not be swept into the
    // terminal path.
    mockJobs['tr1'] = makeJob('tr1', { usageId: 'usage-tr1' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({
      ok: false,
      status: 500,
      json: () => Promise.resolve({ error: 'Could not read the 3D Model generation status. Please try again.' }),
    } as Response));

    renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy).not.toHaveBeenCalledWith('/api/generate/refund', expect.anything());
    expect(mockShowPersistentError).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('keeps polling through a 503 from a FAILED ownership lookup, and completes the job when the lookup recovers', async () => {
    // A status route answers 503 (not 404) when its ownership lookup itself
    // failed — a DB blip, or the circuit breaker failing fast during an
    // outage. That is not a verdict on the job, so it must ride the transient
    // path: no refund, no toast, and the next successful poll carries on as if
    // nothing happened. Were it terminal, one outage would fail and refund
    // every in-flight, correctly bound, paid generation for good.
    mockJobs['ou1'] = makeJob('ou1', { usageId: 'usage-ou1' });
    let statusReads = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (typeof url === 'string' && url.includes('refund')) {
        return new Response('{}', { status: 200 });
      }
      statusReads += 1;
      if (statusReads <= 2) {
        return {
          ok: false,
          status: 503,
          json: () => Promise.resolve({ error: JOB_OWNERSHIP_UNAVAILABLE_MESSAGE }),
        } as Response;
      }
      return {
        ok: true,
        status: 200,
        json: () => Promise.resolve({ jobId: 'job-ou1', status: 'processing', progress: 40 }),
      } as Response;
    });

    renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    // Two 503s so far: still polling, nothing refunded, nothing shown.
    expect(statusReads).toBe(2);
    expect(fetchSpy).not.toHaveBeenCalledWith('/api/generate/refund', expect.anything());
    expect(mockShowPersistentError).not.toHaveBeenCalled();
    expect(mockUpdateJob).not.toHaveBeenCalledWith('ou1', expect.objectContaining({ status: 'failed' }));

    // The lookup recovers: the third poll proceeds normally.
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(statusReads).toBe(3);
    expect(mockUpdateJob).toHaveBeenCalledWith('ou1', { status: 'processing', progress: 40 });
    expect(fetchSpy).not.toHaveBeenCalledWith('/api/generate/refund', expect.anything());
    expect(mockShowPersistentError).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  // ---------------------------------------------------------------------------
  // Music completion — looping audio entity creation
  // ---------------------------------------------------------------------------
  it('imports audio and sets looping audio on entity when music completes with entityId', async () => {
    vi.useRealTimers();
    useMusicArrangementStore.setState({ arrangement: createEmptyArrangement(), past: [], future: [] });

    mockJobs['m2'] = makeJob('m2', {
      type: 'music',
      entityId: 'ent-music-1',
      prompt: 'epic battle theme',
    });

    const originalFileReader = globalThis.FileReader;
    class MockFileReader {
      result = 'data:audio/mpeg;base64,dGVzdA==';
      onloadend: (() => void) | null = null;
      onerror: ((_e: unknown) => void) | null = null;
      readAsDataURL() {
        queueMicrotask(() => { if (this.onloadend) this.onloadend(); });
      }
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    globalThis.FileReader = MockFileReader as any;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const urlStr = typeof url === 'string' ? url : (url as Request).url;
      if (urlStr.includes('/status')) {
        return {
          ok: true,
          json: () => Promise.resolve({
            jobId: 'job-m2',
            status: 'completed',
            progress: 100,
            resultUrl: 'https://example.com/music.mp3',
          }),
        } as Response;
      }
      return {
        ok: true,
        blob: () => Promise.resolve(new Blob(['audio-data'], { type: 'audio/mpeg' })),
      } as Response;
    });

    renderHook(() => useGenerationPolling());

    await vi.waitFor(() => {
      expect(mockImportAudio).toHaveBeenCalledWith(
        'data:audio/mpeg;base64,dGVzdA==',
        expect.any(String),
        expect.any(String),
      );
    });

    expect(mockSetAudio).toHaveBeenCalledWith('ent-music-1', expect.objectContaining({
      loopAudio: true,
      bus: 'music',
      autoplay: true,
      spatial: false,
      volume: 0.7,
    }));

    // #9854: the async/jobId completion path must also land the track as an
    // editable clip in the Music Arrangement editor, not only attach it. Neither
    // the status route nor the post-process metadata reported a duration here, so
    // the clip takes the documented fallback length (30s).
    await vi.waitFor(() => {
      expect(useMusicArrangementStore.getState().arrangement.clips).toHaveLength(1);
    });
    const clip = useMusicArrangementStore.getState().arrangement.clips[0];
    expect(clip).toMatchObject({ sourceUrl: 'TestAsset', sourceDurationSeconds: 30 });

    globalThis.FileReader = originalFileReader;
    vi.useFakeTimers();
  });

  // #9854: the clip duration is a 3-way fallback chain — status-route
  // `data.durationSeconds` wins, then post-process `metadata.durationSeconds`,
  // then the 30s default. The test above pins the default; these two pin the
  // two live sources so a regression that swaps their priority or drops either
  // source fails here instead of shipping a wrong clip length.
  it('uses the status route durationSeconds for the arrangement clip when present', async () => {
    vi.useRealTimers();
    useMusicArrangementStore.setState({ arrangement: createEmptyArrangement(), past: [], future: [] });

    mockJobs['m3'] = makeJob('m3', {
      type: 'music',
      entityId: 'ent-music-3',
      prompt: 'timed theme',
    });

    const originalFileReader = globalThis.FileReader;
    class MockFileReader {
      result = 'data:audio/mpeg;base64,dGVzdA==';
      onloadend: (() => void) | null = null;
      onerror: ((_e: unknown) => void) | null = null;
      readAsDataURL() {
        queueMicrotask(() => { if (this.onloadend) this.onloadend(); });
      }
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    globalThis.FileReader = MockFileReader as any;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const urlStr = typeof url === 'string' ? url : (url as Request).url;
      if (urlStr.includes('/status')) {
        return {
          ok: true,
          json: () => Promise.resolve({
            jobId: 'job-m3',
            status: 'completed',
            progress: 100,
            resultUrl: 'https://example.com/music.mp3',
            durationSeconds: 42,
          }),
        } as Response;
      }
      return {
        ok: true,
        blob: () => Promise.resolve(new Blob(['audio-data'], { type: 'audio/mpeg' })),
      } as Response;
    });

    renderHook(() => useGenerationPolling());

    await vi.waitFor(() => {
      expect(useMusicArrangementStore.getState().arrangement.clips).toHaveLength(1);
    });
    // Verbatim from the status route — not the 30s default, not the metadata.
    expect(useMusicArrangementStore.getState().arrangement.clips[0]).toMatchObject({
      sourceDurationSeconds: 42,
    });

    globalThis.FileReader = originalFileReader;
    vi.useFakeTimers();
  });

  it('falls back to postProcess metadata durationSeconds when the status route omits it', async () => {
    vi.useRealTimers();
    useMusicArrangementStore.setState({ arrangement: createEmptyArrangement(), past: [], future: [] });

    // Only the post-process metadata reports a duration this time; the status
    // response deliberately omits it so the second link of the chain is exercised.
    vi.mocked(postProcess).mockReturnValueOnce({
      ok: true,
      warnings: [],
      metadata: { assetName: 'TestAsset', durationSeconds: 55 },
    });

    mockJobs['m4'] = makeJob('m4', {
      type: 'music',
      entityId: 'ent-music-4',
      prompt: 'metadata-timed theme',
    });

    const originalFileReader = globalThis.FileReader;
    class MockFileReader {
      result = 'data:audio/mpeg;base64,dGVzdA==';
      onloadend: (() => void) | null = null;
      onerror: ((_e: unknown) => void) | null = null;
      readAsDataURL() {
        queueMicrotask(() => { if (this.onloadend) this.onloadend(); });
      }
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    globalThis.FileReader = MockFileReader as any;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const urlStr = typeof url === 'string' ? url : (url as Request).url;
      if (urlStr.includes('/status')) {
        return {
          ok: true,
          json: () => Promise.resolve({
            jobId: 'job-m4',
            status: 'completed',
            progress: 100,
            resultUrl: 'https://example.com/music.mp3',
          }),
        } as Response;
      }
      return {
        ok: true,
        blob: () => Promise.resolve(new Blob(['audio-data'], { type: 'audio/mpeg' })),
      } as Response;
    });

    renderHook(() => useGenerationPolling());

    await vi.waitFor(() => {
      expect(useMusicArrangementStore.getState().arrangement.clips).toHaveLength(1);
    });
    expect(useMusicArrangementStore.getState().arrangement.clips[0]).toMatchObject({
      sourceDurationSeconds: 55,
    });

    globalThis.FileReader = originalFileReader;
    vi.useFakeTimers();
  });

  // ---------------------------------------------------------------------------
  // Sprite sheet slicing on completion
  // ---------------------------------------------------------------------------
  it('slices sprite_sheet on completion and calls setSpriteSheet', async () => {
    mockJobs['ss1'] = makeJob('ss1', {
      type: 'sprite_sheet',
      entityId: 'entity-ss1',
      metadata: { frameCount: 4, frameSize: '64' },
    });

    const OriginalImage = globalThis.Image;
    const origCreateObjectURL = globalThis.URL.createObjectURL;
    const origRevokeObjectURL = globalThis.URL.revokeObjectURL;
    // Restored in a finally: a failing assertion must not leak these
    // stubs into the tests that follow.
    try {
      globalThis.Image = class MockImage {
        naturalWidth = 256;
        naturalHeight = 64;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_url: string) {
          queueMicrotask(() => this.onload?.());
        }
      } as unknown as typeof Image;
      globalThis.URL.createObjectURL = vi.fn(() => 'blob:mock-url');
      globalThis.URL.revokeObjectURL = vi.fn();

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
        const urlStr = typeof url === 'string' ? url : (url as Request).url;
        if (urlStr.includes('/api/generate/sprite-sheet/status')) {
          return {
            ok: true,
            json: () => Promise.resolve({
              jobId: 'job-ss1',
              status: 'completed',
              progress: 100,
              resultUrl: 'https://example.com/spritesheet.png',
            }),
          } as Response;
        }
        return {
          ok: true,
          blob: () => Promise.resolve(new Blob(['fake-png'], { type: 'image/png' })),
        } as Response;
      });

      renderHook(() => useGenerationPolling());

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });

      expect(mockLoadTexture).toHaveBeenCalledWith(
        expect.any(String),
        'TestAsset',
        'entity-ss1',
        'base_color',
        expect.stringMatching(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/),
      );

      // The engine cuts the texture that it has under the id in the sheet (#10408).
      expect(mockSetSpriteSheet).toHaveBeenCalledWith(
        'entity-ss1',
        expect.objectContaining({
          assetId: mockLoadTexture.mock.calls[0]![4],
          frames: expect.arrayContaining([
            expect.objectContaining({ index: 0, x: 0, y: 0 }),
          ]),
        }),
      );

      const completedCall = mockUpdateJob.mock.calls.find(
        (c: unknown[]) => (c[1] as Record<string, unknown>).status === 'completed',
      );
      expect(completedCall).toBeDefined();
      const meta = (completedCall![1] as Record<string, Record<string, unknown>>).metadata;
      expect(meta).toHaveProperty('spriteSheet');
    } finally {
      globalThis.Image = OriginalImage;
      globalThis.URL.createObjectURL = origCreateObjectURL;
      globalThis.URL.revokeObjectURL = origRevokeObjectURL;
    }
  });

  // ---------------------------------------------------------------------------
  // Cleanup
  // ---------------------------------------------------------------------------
  it('stops polling for completed jobs on re-render', async () => {
    mockJobs['c1'] = makeJob('c1', { status: 'completed' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    renderHook(() => useGenerationPolling());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    // Completed jobs should not be polled
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('resets the timeout clock when a job id is polled again after finishing', async () => {
    // The teardown site that mattered is the poll-RESPONSE one (`completed` /
    // `failed`), not the [jobs] sweep. Those paths deleted the id from timersRef,
    // and the sweep only walks `Object.keys(timersRef.current)` — so whatever they
    // forgot became unreachable for the life of the session. `startedAtRef` was
    // the one being forgotten, and that is observable rather than merely a leak:
    // startPolling seeds from `startedAtRef.current[id] ?? Date.now()`, so a
    // re-queued id inherits the finished run's clock. With more than five minutes
    // elapsed the very first poll trips MAX_POLL_DURATION_MS and the fresh job is
    // failed and refunded before a single status request goes out (#9603).
    //
    // Driving the first run to `failed` (not mutating the store to `completed`)
    // is load-bearing: the sweep always cleared startedAtRef itself, so a test
    // that ends the run through the sweep passes against the unfixed code.
    let statusPayload: Record<string, unknown> = {
      jobId: 'job-reuse',
      status: 'failed',
      error: 'Generation failed',
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => ({
        ok: true,
        status: 200,
        json: () => Promise.resolve(statusPayload),
      }) as unknown as Response,
    );

    // No usageId, so the `failed` branch's triggerRefund returns before its fetch.
    mockJobs['reuse'] = makeJob('reuse', { durable: true });
    const { rerender } = renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(mockUpdateJob).toHaveBeenCalledWith('reuse', expect.objectContaining({
      status: 'failed',
    }));

    // The store catches up to the terminal status the poll already applied.
    mockJobs['reuse'] = makeJob('reuse', { durable: true, status: 'failed' });
    rerender();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    // More than the five-minute cap passes with the id idle.
    await act(async () => { await vi.advanceTimersByTimeAsync(6 * 60 * 1000); });

    statusPayload = { jobId: 'job-reuse', status: 'processing', progress: 10 };
    fetchSpy.mockClear();
    mockUpdateJob.mockClear();

    // Same id is queued again — a brand-new run.
    mockJobs['reuse'] = makeJob('reuse', { durable: true, status: 'pending' });
    rerender();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    // It must actually poll, not time out on its first tick.
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/generate/model/status?jobId=job-reuse'),
    );
    const timedOut = mockUpdateJob.mock.calls.some(
      (c: unknown[]) => (c[1] as Record<string, unknown>).error === 'Generation timed out',
    );
    expect(timedOut).toBe(false);
    fetchSpy.mockRestore();
  });

  // ---------------------------------------------------------------------------
  // Durable completion (#8892): rows the QStash callback finished with no tab open
  // ---------------------------------------------------------------------------
  it('imports a hydrated completed job from its DB row without starting a poll loop', async () => {
    // autoPlace false: the model branch then records the result without a download.
    mockJobs['done'] = makeJob('done', { status: 'completed', progress: 100, dbId: 'db-done', needsCompletionSync: true, autoPlace: false, durable: true });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const u = String(url);
      if (u === '/api/jobs/db-done' && (!init || !init.method)) {
        return { ok: true, status: 200, json: async () => ({ status: 'completed', resultUrl: 'https://cdn.example.com/tower.glb', resultMeta: null, errorMessage: null }) } as Response;
      }
      if (u === '/api/jobs/db-done' && init?.method === 'PATCH') {
        return { ok: true, status: 200, json: async () => ({ updated: true }) } as Response;
      }
      throw new Error(`unexpected fetch ${u} ${init?.method ?? 'GET'}`);
    });

    renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    // The row was read once and reflected; the provider status route was never asked.
    expect(fetchSpy.mock.calls.map(([u, i]) => `${(i as RequestInit | undefined)?.method ?? 'GET'} ${String(u)}`)).toEqual([
      'GET /api/jobs/db-done',
      'PATCH /api/jobs/db-done',
    ]);
    expect(mockUpdateJob).toHaveBeenCalledWith('done', expect.objectContaining({ status: 'completed', resultUrl: 'https://cdn.example.com/tower.glb' }));
    expect(mockUpdateJob).toHaveBeenCalledWith('done', { needsCompletionSync: false });
    expect(JSON.parse(String((fetchSpy.mock.calls[1][1] as RequestInit).body))).toEqual({ imported: true });
    // No timer: a terminal job is not polled.
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('refunds and fails a hydrated failed job from its DB row, with the server message', async () => {
    mockJobs['lost'] = makeJob('lost', { status: 'failed', dbId: 'db-lost', needsCompletionSync: true, usageId: 'usage-lost', durable: true });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const u = String(url);
      if (u === '/api/jobs/db-lost' && !init?.method) {
        return { ok: true, status: 200, json: async () => ({ status: 'failed', resultUrl: null, resultMeta: null, errorMessage: 'The provider rejected this prompt. Try a different description.' }) } as Response;
      }
      if (u.includes('refund')) return { ok: true, status: 200, json: async () => ({}) } as Response;
      if (u === '/api/jobs/db-lost' && init?.method === 'PATCH') return { ok: true, status: 200, json: async () => ({ updated: true }) } as Response;
      throw new Error(`unexpected fetch ${u}`);
    });

    renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    expect(fetchSpy.mock.calls.some(([u]) => String(u).includes('refund'))).toBe(true);
    expect(mockUpdateJob).toHaveBeenCalledWith('lost', { status: 'failed', error: 'The provider rejected this prompt. Try a different description.' });
    expect(mockShowPersistentError).toHaveBeenCalledWith('The provider rejected this prompt. Try a different description.', expect.anything());
    expect(mockUpdateJob).toHaveBeenCalledWith('lost', { needsCompletionSync: false });
  });

  it('keeps needsCompletionSync when the row read fails, so a later load retries', async () => {
    mockJobs['flaky'] = makeJob('flaky', { status: 'completed', dbId: 'db-flaky', needsCompletionSync: true, durable: true });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({ ok: false, status: 503, json: async () => ({}) } as Response));

    renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    expect(mockUpdateJob).not.toHaveBeenCalledWith('flaky', { needsCompletionSync: false });
    expect(mockUpdateJob).not.toHaveBeenCalledWith('flaky', expect.objectContaining({ status: 'completed' }));
  });

  it('reads a durable job\'s own row before the provider status route when durable completion is enabled', async () => {
    mockDurable.enabled = true;
    mockJobs['dur'] = makeJob('dur', { durable: true, dbId: 'db-dur', autoPlace: false });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url);
      if (u === '/api/jobs/db-dur') {
        return { ok: true, status: 200, json: async () => ({ status: 'completed', resultUrl: 'https://cdn.example.com/dur.glb', resultMeta: null, errorMessage: null }) } as Response;
      }
      throw new Error(`provider status route must not be asked: ${u}`);
    });

    const { unmount } = renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0][0])).toBe('/api/jobs/db-dur');
    expect(mockUpdateJob).toHaveBeenCalledWith('dur', expect.objectContaining({ status: 'completed', resultUrl: 'https://cdn.example.com/dur.glb' }));
    // Settled from the row: the 30 s safety loop is torn down.
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('falls through to the provider status route when the row is still in flight or unreadable', async () => {
    mockDurable.enabled = true;
    mockJobs['dur2'] = makeJob('dur2', { durable: true, dbId: 'db-dur2' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url);
      if (u === '/api/jobs/db-dur2') return { ok: true, status: 200, json: async () => ({ status: 'processing', resultUrl: null, resultMeta: null, errorMessage: null }) } as Response;
      return { ok: true, status: 200, json: async () => ({ jobId: 'job-dur2', status: 'processing', progress: 42 }) } as Response;
    });

    const { unmount } = renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    expect(fetchSpy.mock.calls.map(([u]) => String(u))).toEqual(['/api/jobs/db-dur2', '/api/generate/model/status?jobId=job-dur2']);
    expect(mockUpdateJob).toHaveBeenCalledWith('dur2', { status: 'processing', progress: 42 });
    unmount();
  });

  it('does not read the DB row for durable jobs when durable completion is disabled', async () => {
    mockDurable.enabled = false;
    mockJobs['dur3'] = makeJob('dur3', { durable: true, dbId: 'db-dur3' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      mockFetchResponse({ jobId: 'job-dur3', status: 'processing', progress: 10 }),
    );
    const { unmount } = renderHook(() => useGenerationPolling());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetchSpy.mock.calls.map(([u]) => String(u))).toEqual(['/api/generate/model/status?jobId=job-dur3']);
    unmount();
  });

  it('clears all timers on unmount', async () => {
    mockJobs['u1'] = makeJob('u1');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      mockFetchResponse({ jobId: 'job-u1', status: 'processing', progress: 10 }),
    );

    const { unmount } = renderHook(() => useGenerationPolling());

    // Let the poll loop start so there is a live timer to clear.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    const pollsBeforeUnmount = fetchSpy.mock.calls.length;
    expect(pollsBeforeUnmount).toBeGreaterThan(0);

    unmount();

    // A cleared timer issues no further polls, however far the clock runs.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(pollsBeforeUnmount);
    expect(vi.getTimerCount()).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // Auto-place: model import gated on autoPlace flag
  // ---------------------------------------------------------------------------
  describe('auto-place model', () => {
    function setupModelCompletion(jobOverrides: Record<string, unknown> = {}) {
      mockJobs['ap1'] = makeJob('ap1', {
        type: 'model',
        prompt: 'a sword',
        ...jobOverrides,
      });

      const origFileReader = globalThis.FileReader;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (globalThis as any).FileReader = class {
        onloadend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        result = 'data:model/gltf-binary;base64,AAAA';
        readAsDataURL = vi.fn().mockImplementation(function (this: { onloadend: (() => void) | null }) {
          if (this.onloadend) this.onloadend();
        });
      };

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
        const urlStr = typeof url === 'string' ? url : (url as Request).url;
        if (urlStr.includes('/status')) {
          return {
            ok: true,
            json: () => Promise.resolve({
              jobId: 'job-ap1',
              status: 'completed',
              progress: 100,
              resultUrl: 'https://example.com/model.glb',
            }),
          } as Response;
        }
        return {
          ok: true,
          blob: () => Promise.resolve(new Blob(['glb-data'], { type: 'model/gltf-binary' })),
        } as Response;
      });

      return () => { globalThis.FileReader = origFileReader; };
    }

    it('imports model into scene when autoPlace is true', async () => {
      const cleanup = setupModelCompletion({ autoPlace: true, targetEntityId: 'ent-1' });

      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });

      // The job's targetEntityId must be threaded through as the 3rd arg so the
      // model replaces the placeholder entity in place rather than spawning a sibling.
      expect(mockImportGltf).toHaveBeenCalledWith(
        'data:model/gltf-binary;base64,AAAA',
        'TestAsset',
        'ent-1',
        expect.any(String),
      );

      expect(mockUpdateJob).toHaveBeenCalledWith('ap1', expect.objectContaining({
        status: 'completed',
        metadata: expect.objectContaining({ autoPlaced: true, targetEntityId: 'ent-1' }),
      }));

      cleanup();
    });

    it('imports model when autoPlace is undefined (legacy behavior)', async () => {
      const cleanup = setupModelCompletion({}); // no autoPlace field

      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });

      expect(mockImportGltf).toHaveBeenCalled();
      cleanup();
    });

    it('skips import when autoPlace is false', async () => {
      const cleanup = setupModelCompletion({ autoPlace: false });

      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });

      expect(mockImportGltf).not.toHaveBeenCalled();

      expect(mockUpdateJob).toHaveBeenCalledWith('ap1', expect.objectContaining({
        status: 'completed',
        metadata: expect.objectContaining({ autoPlaced: false }),
      }));

      cleanup();
    });

    // The command is answered when it is queued; the engine loads the model later (#10409).
    it.each([
      ['MODEL_SHOWN', {}, { autoPlaced: true }],
      ['MODEL_LOAD_FAILED', { reason: 'a part of it could not be read' }, { autoPlaced: false, placementError: 'a part of it could not be read' }],
      ['ASSET_IMPORT_FAILED', { kind: 'gltf_model', reason: 'the file is too large' }, { autoPlaced: false, placementError: 'the file is too large' }],
    ])('waits for the engine: %s', async (event, payload, recorded) => {
      const cleanup = setupModelCompletion({ autoPlace: true, targetEntityId: 'ent-1' });
      mockImportGltf.mockReturnValueOnce({ success: true });

      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const assetId = mockImportGltf.mock.calls[0]![3];
      // Bytes received, another model shown: neither is an answer about this one.
      engineSays('ASSET_IMPORTED', { assetId, name: 'TestAsset', kind: 'gltf_model', fileSize: 1 });
      engineSays('MODEL_SHOWN', { assetId: 'another' });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(mockUpdateJob).not.toHaveBeenCalledWith('ap1', expect.objectContaining({ status: 'completed' }));

      engineSays(event, { assetId, name: 'TestAsset', ...payload });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const done = mockUpdateJob.mock.calls.find((call) => call[1].status === 'completed')![1];
      expect(done.metadata).toMatchObject(recorded);
      expect('placementError' in done.metadata).toBe('placementError' in recorded);
      cleanup();
    });

    it('records a refused import as not placed, with the reason, rather than autoPlaced: true', async () => {
      // The engine inspects a model before queueing it and refuses one whose
      // textures are KTX2 (#10396); the generation itself succeeded, so the
      // job completes, but it must not claim the model was added.
      const cleanup = setupModelCompletion({ autoPlace: true, targetEntityId: 'ent-1' });
      const reason = 'image #0 is a KTX2 texture (declared by its mimeType); KTX2 textures are not supported, convert the model\'s textures to PNG or JPEG and import again';
      mockImportGltf.mockReturnValueOnce({ success: false, error: reason });

      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });

      expect(mockImportGltf).toHaveBeenCalledTimes(1);
      expect(mockUpdateJob).toHaveBeenCalledWith('ap1', expect.objectContaining({
        status: 'completed',
        metadata: expect.objectContaining({
          autoPlaced: false,
          placementError: reason,
          targetEntityId: 'ent-1',
        }),
      }));

      cleanup();
    });

    it('records a model that completes while no engine is attached as not placed, with that reason', async () => {
      // The real slice with no dispatcher used to answer `success: true`, so
      // the job was recorded as placed when nothing had been queued (#10396).
      const cleanup = setupModelCompletion({ autoPlace: true, targetEntityId: 'ent-1' });
      mockImportGltf.mockImplementationOnce(createSliceStore(createAssetSlice).getState().importGltf);

      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });

      expect(mockImportGltf).toHaveBeenCalledTimes(1);
      expect(mockUpdateJob).toHaveBeenCalledWith('ap1', expect.objectContaining({
        status: 'completed',
        metadata: expect.objectContaining({
          autoPlaced: false,
          placementError: ENGINE_NOT_ATTACHED,
          targetEntityId: 'ent-1',
        }),
      }));
      // A plain rejection: no refusal toast, and the job is not failed or refunded.
      expect(mockShowPersistentError).not.toHaveBeenCalled();
      expect(mockUpdateJob).not.toHaveBeenCalledWith('ap1', expect.objectContaining({ status: 'failed' }));

      cleanup();
    });
  });

  // ---------------------------------------------------------------------------
  // Auto-place: texture loading with materialSlot
  // ---------------------------------------------------------------------------
  describe('auto-place texture', () => {
    function setupTextureCompletion(jobOverrides: Record<string, unknown> = {}) {
      mockJobs['at1'] = makeJob('at1', {
        type: 'texture',
        prompt: 'wood texture',
        entityId: 'ent-tex-1',
        ...jobOverrides,
      });

      const origFileReader = globalThis.FileReader;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (globalThis as any).FileReader = class {
        onloadend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        result = 'data:image/png;base64,AAAA';
        readAsDataURL = vi.fn().mockImplementation(function (this: { onloadend: (() => void) | null }) {
          if (this.onloadend) this.onloadend();
        });
      };

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
        const urlStr = typeof url === 'string' ? url : (url as Request).url;
        if (urlStr.includes('/status')) {
          return {
            ok: true,
            json: () => Promise.resolve({
              jobId: 'job-at1',
              status: 'completed',
              progress: 100,
              maps: {
                albedo: 'https://example.com/albedo.png',
                normal: 'https://example.com/normal.png',
              },
            }),
          } as Response;
        }
        return {
          ok: true,
          blob: () => Promise.resolve(new Blob(['img-data'], { type: 'image/png' })),
        } as Response;
      });

      return () => { globalThis.FileReader = origFileReader; };
    }

    it('applies all texture maps to target entity when no materialSlot specified', async () => {
      const cleanup = setupTextureCompletion({ autoPlace: true, targetEntityId: 'ent-tex-target' });

      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });

      // Should apply both albedo (base_color) and normal maps
      expect(mockLoadTexture).toHaveBeenCalledWith(
        'data:image/png;base64,AAAA',
        expect.stringContaining('albedo'),
        'ent-tex-target',
        'base_color',
        expect.any(String),
      );
      expect(mockLoadTexture).toHaveBeenCalledWith(
        'data:image/png;base64,AAAA',
        expect.stringContaining('normal'),
        'ent-tex-target',
        'normal_map',
        expect.any(String),
      );

      cleanup();
    });

    // A 2D sprite has one image and no material (#10399): the colour map
    // becomes the sprite's image and the material-only maps are skipped and
    // named, instead of each reaching the engine as "no material".
    it('on a 2D sprite: the albedo map becomes the sprite image, the normal map is skipped and named', async () => {
      mockSprites['ent-tex-sprite'] = { textureAssetId: null };
      const cleanup = setupTextureCompletion({ autoPlace: true, targetEntityId: 'ent-tex-sprite' });

      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });

      expect(mockLoadTexture).toHaveBeenCalledExactlyOnceWith(
        'data:image/png;base64,AAAA',
        expect.stringContaining('albedo'),
        'ent-tex-sprite',
        'sprite',
        expect.any(String),
      );
      expect(mockUpdateJob).toHaveBeenCalledWith('at1', expect.objectContaining({
        status: 'completed',
        metadata: expect.objectContaining({ autoPlaced: true, skippedMaps: ['normal'] }),
      }));
      cleanup();
    });

    it('on a 2D sprite with only a material map requested: nothing is sent and the record says why', async () => {
      mockSprites['ent-tex-sprite'] = { textureAssetId: null };
      const cleanup = setupTextureCompletion({ autoPlace: true, targetEntityId: 'ent-tex-sprite', materialSlot: 'normal_map' });

      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });

      expect(mockLoadTexture).not.toHaveBeenCalled();
      expect(mockUpdateJob).toHaveBeenCalledWith('at1', expect.objectContaining({
        status: 'completed',
        metadata: expect.objectContaining({
          autoPlaced: false,
          skippedMaps: ['normal'],
          placementError: 'a 2D sprite takes only the colour map, so normal could not be applied',
        }),
      }));
      cleanup();
    });

    it('applies only the specified materialSlot map', async () => {
      const cleanup = setupTextureCompletion({
        autoPlace: true,
        targetEntityId: 'ent-tex-target',
        materialSlot: 'normal_map',
      });

      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });

      // Should only apply normal map, not albedo
      expect(mockLoadTexture).toHaveBeenCalledTimes(1);
      expect(mockLoadTexture).toHaveBeenCalledWith(
        'data:image/png;base64,AAAA',
        expect.stringContaining('normal'),
        'ent-tex-target',
        'normal_map',
        expect.any(String),
      );

      expect(mockUpdateJob).toHaveBeenCalledWith('at1', expect.objectContaining({
        status: 'completed',
        metadata: expect.objectContaining({
          autoPlaced: true,
          targetEntityId: 'ent-tex-target',
          materialSlot: 'normal_map',
        }),
      }));

      cleanup();
    });

    it('records a map that the engine could not apply, though it accepted it (#10409)', async () => {
      const cleanup = setupTextureCompletion({ autoPlace: true, targetEntityId: 'ent-tex-target' });
      mockLoadTexture.mockReturnValueOnce({ success: true }).mockReturnValueOnce({ success: true });

      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const [albedo, normal] = mockLoadTexture.mock.calls.map((call) => call[4]);
      engineSays('TEXTURE_LOAD_ERROR', { assetId: normal, name: 'n', entityId: 'ent-tex-target', slot: 'normal_map', reason: 'the image could not be decoded' });
      engineSays('ASSET_IMPORTED', { assetId: albedo, name: 'a', kind: 'texture', fileSize: 1 });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });

      expect(mockUpdateJob).toHaveBeenCalledWith('at1', expect.objectContaining({
        status: 'completed',
        metadata: expect.objectContaining({ autoPlaced: false, placementError: 'normal: the image could not be decoded' }),
      }));
      cleanup();
    });

    it('records a refused map as not placed, naming the map and the reason', async () => {
      // A provider that returns a map in a format the engine has no decoder
      // for is refused by the slice before the command is built (#10396).
      // One refused map out of two means the material was NOT fully placed.
      const cleanup = setupTextureCompletion({ autoPlace: true, targetEntityId: 'ent-tex-target' });
      const reason = "unsupported texture format 'image/webp'; accepted formats are image/png, image/jpeg";
      mockLoadTexture
        .mockReturnValueOnce({ success: false, error: reason })
        .mockImplementationOnce((_data, name, _entity, _slot, assetId) => {
          engineSays('ASSET_IMPORTED', { assetId, name, kind: 'texture', fileSize: 1 });
          return { success: true };
        });

      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });

      expect(mockLoadTexture).toHaveBeenCalledTimes(2);
      expect(mockUpdateJob).toHaveBeenCalledWith('at1', expect.objectContaining({
        status: 'completed',
        metadata: expect.objectContaining({
          autoPlaced: false,
          placementError: `albedo: ${reason}`,
          targetEntityId: 'ent-tex-target',
        }),
      }));

      cleanup();
    });

    it('skips texture loading when autoPlace is false', async () => {
      const cleanup = setupTextureCompletion({ autoPlace: false });

      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });

      expect(mockLoadTexture).not.toHaveBeenCalled();

      expect(mockUpdateJob).toHaveBeenCalledWith('at1', expect.objectContaining({
        status: 'completed',
      }));

      cleanup();
    });

    it('uses targetEntityId over entityId when both are present', async () => {
      const cleanup = setupTextureCompletion({
        autoPlace: true,
        entityId: 'legacy-entity',
        targetEntityId: 'target-entity',
      });

      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });

      // Should use targetEntityId, not entityId
      for (const call of mockLoadTexture.mock.calls) {
        expect(call[2]).toBe('target-entity');
      }

      cleanup();
    });
  });

  // ---------------------------------------------------------------------------
  // Auto-place: sprite with materialSlot
  // ---------------------------------------------------------------------------
  describe('auto-place sprite', () => {
    it('applies sprite texture to targetEntityId with materialSlot', async () => {
      mockJobs['sp2'] = makeJob('sp2', {
        type: 'sprite',
        prompt: 'hero sprite',
        autoPlace: true,
        targetEntityId: 'ent-sprite',
        materialSlot: 'emissive',
      });

      const origFileReader = globalThis.FileReader;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (globalThis as any).FileReader = class {
        onloadend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        result = 'data:image/png;base64,SPRITE';
        readAsDataURL = vi.fn().mockImplementation(function (this: { onloadend: (() => void) | null }) {
          if (this.onloadend) this.onloadend();
        });
      };

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
        const urlStr = typeof url === 'string' ? url : (url as Request).url;
        if (urlStr.includes('/status')) {
          return {
            ok: true,
            json: () => Promise.resolve({
              jobId: 'job-sp2',
              status: 'completed',
              progress: 100,
              resultUrl: 'https://example.com/sprite.png',
            }),
          } as Response;
        }
        return {
          ok: true,
          blob: () => Promise.resolve(new Blob(['sprite'], { type: 'image/png' })),
        } as Response;
      });

      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });

      expect(mockLoadTexture).toHaveBeenCalledWith(
        'data:image/png;base64,SPRITE',
        'TestAsset',
        'ent-sprite',
        'emissive',
        expect.any(String),
      );

      expect(mockUpdateJob).toHaveBeenCalledWith('sp2', expect.objectContaining({
        status: 'completed',
        metadata: expect.objectContaining({
          autoPlaced: true,
          targetEntityId: 'ent-sprite',
          materialSlot: 'emissive',
        }),
      }));

      globalThis.FileReader = origFileReader;
    });

    it('skips sprite texture when autoPlace is false', async () => {
      mockJobs['sp3'] = makeJob('sp3', {
        type: 'sprite',
        prompt: 'enemy sprite',
        autoPlace: false,
        entityId: 'ent-nope',
      });

      const origFileReader = globalThis.FileReader;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (globalThis as any).FileReader = class {
        onloadend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        result = 'data:image/png;base64,SPRITE';
        readAsDataURL = vi.fn().mockImplementation(function (this: { onloadend: (() => void) | null }) {
          if (this.onloadend) this.onloadend();
        });
      };

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
        const urlStr = typeof url === 'string' ? url : (url as Request).url;
        if (urlStr.includes('/status')) {
          return {
            ok: true,
            json: () => Promise.resolve({
              jobId: 'job-sp3',
              status: 'completed',
              progress: 100,
              resultUrl: 'https://example.com/sprite.png',
            }),
          } as Response;
        }
        return {
          ok: true,
          blob: () => Promise.resolve(new Blob(['sprite'], { type: 'image/png' })),
        } as Response;
      });

      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });

      expect(mockLoadTexture).not.toHaveBeenCalled();
      globalThis.FileReader = origFileReader;
    });
  });

  // ---------------------------------------------------------------------------
  // A refused placement is recorded at EVERY site that places an image (#10396)
  // ---------------------------------------------------------------------------
  describe('auto-place refusals', () => {
    const REASON = "unsupported texture format 'image/webp'; accepted formats are image/png, image/jpeg";

    /** A completed image job of `type`, whose download reads as a PNG data URL. */
    function setupImageCompletion(id: string, type: string, jobOverrides: Record<string, unknown> = {}) {
      mockJobs[id] = makeJob(id, {
        type,
        prompt: 'a thing',
        autoPlace: true,
        targetEntityId: 'ent-refused',
        ...jobOverrides,
      });

      const origFileReader = globalThis.FileReader;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (globalThis as any).FileReader = class {
        onloadend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        result = 'data:image/png;base64,AAAA';
        readAsDataURL = vi.fn().mockImplementation(function (this: { onloadend: (() => void) | null }) {
          if (this.onloadend) this.onloadend();
        });
      };

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
        const urlStr = typeof url === 'string' ? url : (url as Request).url;
        if (urlStr.includes('/status')) {
          return {
            ok: true,
            json: () => Promise.resolve({
              jobId: `job-${id}`,
              status: 'completed',
              progress: 100,
              resultUrl: 'https://example.com/image.png',
            }),
          } as Response;
        }
        return {
          ok: true,
          blob: () => Promise.resolve(new Blob(['img'], { type: 'image/png' })),
        } as Response;
      });

      return () => { globalThis.FileReader = origFileReader; };
    }

    async function runToCompletion() {
      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    }

    it('sprite / tileset: a refused texture is recorded as not placed, with the reason', async () => {
      const cleanup = setupImageCompletion('rs1', 'sprite', { materialSlot: 'emissive' });
      mockLoadTexture.mockReturnValueOnce({ success: false, error: REASON });

      await runToCompletion();

      expect(mockLoadTexture).toHaveBeenCalledTimes(1);
      expect(mockUpdateJob).toHaveBeenCalledWith('rs1', expect.objectContaining({
        status: 'completed',
        metadata: expect.objectContaining({
          autoPlaced: false,
          placementError: REASON,
          targetEntityId: 'ent-refused',
          materialSlot: 'emissive',
        }),
      }));
      cleanup();
    });

    it('pixel-art: a refused texture is recorded as not placed, with the reason', async () => {
      const cleanup = setupImageCompletion('rp1', 'pixel-art');
      mockLoadTexture.mockReturnValueOnce({ success: false, error: REASON });

      await runToCompletion();

      expect(mockLoadTexture).toHaveBeenCalledTimes(1);
      expect(mockUpdateJob).toHaveBeenCalledWith('rp1', expect.objectContaining({
        status: 'completed',
        metadata: expect.objectContaining({
          autoPlaced: false,
          placementError: REASON,
          targetEntityId: 'ent-refused',
          materialSlot: 'base_color',
        }),
      }));
      cleanup();
    });

    it('sprite sheet: the sheet is still sliced, but a refused texture is recorded as not placed', async () => {
      const cleanup = setupImageCompletion('rss1', 'sprite_sheet', { metadata: { frameCount: 4, frameSize: '64' } });
      const OriginalImage = globalThis.Image;
      const origCreateObjectURL = globalThis.URL.createObjectURL;
      const origRevokeObjectURL = globalThis.URL.revokeObjectURL;
      // Restored in a finally: a failing assertion must not leak these
      // stubs into the tests that follow.
      try {
        globalThis.Image = class MockImage {
          naturalWidth = 256;
          naturalHeight = 64;
          onload: (() => void) | null = null;
          onerror: (() => void) | null = null;
          set src(_url: string) {
            queueMicrotask(() => this.onload?.());
          }
        } as unknown as typeof Image;
        globalThis.URL.createObjectURL = vi.fn(() => 'blob:mock-url');
        globalThis.URL.revokeObjectURL = vi.fn();
        mockLoadTexture.mockReturnValueOnce({ success: false, error: REASON });

        await runToCompletion();

        expect(mockLoadTexture).toHaveBeenCalledTimes(1);
        expect(mockSetSpriteSheet).toHaveBeenCalledWith('ent-refused', expect.anything());
        expect(mockUpdateJob).toHaveBeenCalledWith('rss1', expect.objectContaining({
          status: 'completed',
          metadata: expect.objectContaining({
            autoPlaced: false,
            placementError: REASON,
            targetEntityId: 'ent-refused',
            spriteSheet: expect.objectContaining({ frameCount: 4 }),
          }),
        }));
      } finally {
        globalThis.Image = OriginalImage;
        globalThis.URL.createObjectURL = origCreateObjectURL;
        globalThis.URL.revokeObjectURL = origRevokeObjectURL;
        cleanup();
      }
    });

    it('sprite sheet: aimed at a 2D sprite, the texture goes to the sprite slot (#10399)', async () => {
      // The image reaches the sprite instead of a material the sprite does not have.
      mockSprites['ent-sheet'] = { textureAssetId: null };
      const cleanup = setupImageCompletion('rss2', 'sprite_sheet', {
        targetEntityId: 'ent-sheet',
        metadata: { frameCount: 4, frameSize: '64' },
      });
      const OriginalImage = globalThis.Image;
      const origCreateObjectURL = globalThis.URL.createObjectURL;
      const origRevokeObjectURL = globalThis.URL.revokeObjectURL;
      try {
        globalThis.Image = class MockImage {
          naturalWidth = 256;
          naturalHeight = 64;
          onload: (() => void) | null = null;
          onerror: (() => void) | null = null;
          set src(_url: string) {
            queueMicrotask(() => this.onload?.());
          }
        } as unknown as typeof Image;
        globalThis.URL.createObjectURL = vi.fn(() => 'blob:mock-url');
        globalThis.URL.revokeObjectURL = vi.fn();

        await runToCompletion();

        expect(mockLoadTexture).toHaveBeenCalledTimes(1);
        expect(mockLoadTexture).toHaveBeenCalledWith(expect.any(String), expect.any(String), 'ent-sheet', 'sprite', expect.any(String));
        expect(mockSetSpriteSheet).toHaveBeenCalledWith('ent-sheet', expect.objectContaining({ assetId: mockLoadTexture.mock.calls[0]![4] }));
      } finally {
        globalThis.Image = OriginalImage;
        globalThis.URL.createObjectURL = origCreateObjectURL;
        globalThis.URL.revokeObjectURL = origRevokeObjectURL;
        cleanup();
      }
    });

    it('sprite: a job that completes while no engine is attached is recorded as not placed, with that reason', async () => {
      // The real slice's answer with no dispatcher set, which is this file's
      // state throughout: `{ success: false, error: ENGINE_NOT_ATTACHED }`,
      // a rejection with no toast. It used to be `{ success: true }`.
      const cleanup = setupImageCompletion('na1', 'sprite');
      mockLoadTexture.mockImplementationOnce(createSliceStore(createAssetSlice).getState().loadTexture);

      await runToCompletion();

      expect(mockLoadTexture).toHaveBeenCalledTimes(1);
      expect(ENGINE_NOT_ATTACHED).toBe('the engine is not attached');
      expect(mockUpdateJob).toHaveBeenCalledWith('na1', expect.objectContaining({
        status: 'completed',
        metadata: expect.objectContaining({
          autoPlaced: false,
          placementError: ENGINE_NOT_ATTACHED,
          targetEntityId: 'ent-refused',
        }),
      }));
      expect(mockShowPersistentError).not.toHaveBeenCalled();
      cleanup();
    });
  });

  // ---------------------------------------------------------------------------
  // A generated image served without a usable Content-Type (#10396)
  // ---------------------------------------------------------------------------
  describe('a generated image served without a usable type', () => {
    /** The 8-byte PNG signature: what the poller sniffs. */
    const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    /** A JPEG SOI marker plus the APP0 marker after it. */
    const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);

    /**
     * A completed sprite job whose download is `blob`, which the FileReader
     * stub reads as `dataUrl` - the header the real FileReader would write
     * from the blob's type.
     */
    function setupUntypedCompletion(id: string, blob: Blob, dataUrl: string, jobOverrides: Record<string, unknown> = {}) {
      mockJobs[id] = makeJob(id, {
        type: 'sprite',
        prompt: 'a thing',
        autoPlace: true,
        targetEntityId: 'ent-untyped',
        ...jobOverrides,
      });

      const origFileReader = globalThis.FileReader;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (globalThis as any).FileReader = class {
        onloadend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        result = dataUrl;
        readAsDataURL = vi.fn().mockImplementation(function (this: { onloadend: (() => void) | null }) {
          if (this.onloadend) this.onloadend();
        });
      };

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
        const urlStr = typeof url === 'string' ? url : (url as Request).url;
        if (urlStr.includes('/status')) {
          return {
            ok: true,
            json: () => Promise.resolve({
              jobId: `job-${id}`,
              status: 'completed',
              progress: 100,
              resultUrl: 'https://example.com/image',
            }),
          } as Response;
        }
        return { ok: true, blob: () => Promise.resolve(blob) } as Response;
      });

      return () => { globalThis.FileReader = origFileReader; };
    }

    async function runToCompletion() {
      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    }

    it('a PNG served with an empty type is declared image/png before it is placed', async () => {
      // `data:;base64,` is what the FileReader writes for a typeless blob, and
      // the format gate refuses it as unrecognised: a correctly generated
      // image was recorded as not placed.
      const cleanup = setupUntypedCompletion('ut1', new Blob([PNG_BYTES], { type: '' }), 'data:;base64,iVBORw0KGgoAAAANSUhEUg==');

      await runToCompletion();

      expect(mockLoadTexture).toHaveBeenCalledWith(
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
        'TestAsset',
        'ent-untyped',
        'base_color',
        expect.any(String),
      );
      expect(mockUpdateJob).toHaveBeenCalledWith('ut1', expect.objectContaining({
        status: 'completed',
        metadata: expect.objectContaining({ autoPlaced: true, targetEntityId: 'ent-untyped' }),
      }));
      cleanup();
    });

    it('a JPEG served as application/octet-stream is declared image/jpeg', async () => {
      const cleanup = setupUntypedCompletion(
        'ut2',
        new Blob([JPEG_BYTES], { type: 'application/octet-stream' }),
        'data:application/octet-stream;base64,/9j/4A==',
      );

      await runToCompletion();

      expect(mockLoadTexture).toHaveBeenCalledWith('data:image/jpeg;base64,/9j/4A==', 'TestAsset', 'ent-untyped', 'base_color', expect.any(String));
      cleanup();
    });

    it('a typeless blob with neither signature is left as it is, so the gate still refuses it', async () => {
      // RIFF....WEBP: a WebP the storage served untyped. Guessing a type for
      // it would send it to a decoder that cannot read it.
      const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
      const cleanup = setupUntypedCompletion('ut3', new Blob([webp], { type: '' }), 'data:;base64,UklGRgAAAABXRUJQ');

      await runToCompletion();

      expect(mockLoadTexture).toHaveBeenCalledWith('data:;base64,UklGRgAAAABXRUJQ', 'TestAsset', 'ent-untyped', 'base_color', expect.any(String));
      cleanup();
    });

    it('the bytes outrank a wrong served type: a PNG served as image/webp is declared image/png', async () => {
      // The engine picks its decoder from the header; a PNG declared WebP was
      // refused by the gate although nothing about the image was wrong.
      const cleanup = setupUntypedCompletion('ut4', new Blob([PNG_BYTES], { type: 'image/webp' }), 'data:image/webp;base64,iVBORw0KGgo=');

      await runToCompletion();

      expect(mockLoadTexture).toHaveBeenCalledWith('data:image/png;base64,iVBORw0KGgo=', 'TestAsset', 'ent-untyped', 'base_color', expect.any(String));
      cleanup();
    });

    it.each([
      ['binary/octet-stream', JPEG_BYTES, '/9j/4A==', 'image/jpeg'],
      ['text/plain', PNG_BYTES, 'iVBORw0KGgo=', 'image/png'],
    ] as const)('an image served as %s is declared by its bytes', async (served, bytes, body, expected) => {
      const cleanup = setupUntypedCompletion('ut5', new Blob([bytes], { type: served }), `data:${served};base64,${body}`);

      await runToCompletion();

      expect(mockLoadTexture).toHaveBeenCalledWith(`data:${expected};base64,${body}`, 'TestAsset', 'ent-untyped', 'base_color', expect.any(String));
      cleanup();
    });

    it('a JPEG served as image/png is declared image/jpeg, so the engine does not decode it as a PNG', async () => {
      const cleanup = setupUntypedCompletion('ut6', new Blob([JPEG_BYTES], { type: 'image/png' }), 'data:image/png;base64,/9j/4A==');

      await runToCompletion();

      expect(mockLoadTexture).toHaveBeenCalledWith('data:image/jpeg;base64,/9j/4A==', 'TestAsset', 'ent-untyped', 'base_color', expect.any(String));
      cleanup();
    });

    // A 2D sprite renders from its SpriteData, not from a material: with no
    // slot named, a generated image aimed at a sprite entity goes to the
    // `sprite` slot the engine now applies (#10399). Before, `base_color`
    // found no material, changed nothing, and was recorded as placed.
    describe('the default slot for a 2D sprite target', () => {
      it.each(['sprite', 'tileset', 'pixel-art'])('a %s job aimed at a sprite entity goes to the sprite slot', async (type) => {
        mockSprites['ent-untyped'] = { textureAssetId: null };
        const cleanup = setupUntypedCompletion('ds1', new Blob([PNG_BYTES], { type: 'image/png' }), 'data:image/png;base64,iVBORw0KGgo=', { type });

        await runToCompletion();

        expect(mockLoadTexture).toHaveBeenCalledWith('data:image/png;base64,iVBORw0KGgo=', expect.any(String), 'ent-untyped', 'sprite', expect.any(String));
        expect(mockUpdateJob).toHaveBeenCalledWith('ds1', expect.objectContaining({
          metadata: expect.objectContaining({ materialSlot: 'sprite' }),
        }));
        cleanup();
      });

      it('a slot the job named still wins on a sprite entity', async () => {
        mockSprites['ent-untyped'] = { textureAssetId: null };
        const cleanup = setupUntypedCompletion('ds2', new Blob([PNG_BYTES], { type: 'image/png' }), 'data:image/png;base64,iVBORw0KGgo=', { materialSlot: 'emissive' });

        await runToCompletion();

        expect(mockLoadTexture).toHaveBeenCalledWith('data:image/png;base64,iVBORw0KGgo=', 'TestAsset', 'ent-untyped', 'emissive', expect.any(String));
        cleanup();
      });

      it('an entity with no sprite data keeps the base colour slot', async () => {
        mockSprites['some-other-entity'] = { textureAssetId: null };
        const cleanup = setupUntypedCompletion('ds3', new Blob([PNG_BYTES], { type: 'image/png' }), 'data:image/png;base64,iVBORw0KGgo=');

        await runToCompletion();

        expect(mockLoadTexture).toHaveBeenCalledWith('data:image/png;base64,iVBORw0KGgo=', 'TestAsset', 'ent-untyped', 'base_color', expect.any(String));
        cleanup();
      });
    });
  });

  // ---------------------------------------------------------------------------
  // Auto-place: music with targetEntityId
  // ---------------------------------------------------------------------------
  describe('auto-place music', () => {
    it('skips audio attachment when autoPlace is false', async () => {
      vi.useRealTimers();

      mockJobs['m3'] = makeJob('m3', {
        type: 'music',
        entityId: 'ent-music-skip',
        autoPlace: false,
        prompt: 'calm music',
      });

      const origFileReader = globalThis.FileReader;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (globalThis as any).FileReader = class {
        result = 'data:audio/mpeg;base64,dGVzdA==';
        onloadend: (() => void) | null = null;
        onerror: ((_e: unknown) => void) | null = null;
        readAsDataURL() {
          queueMicrotask(() => { if (this.onloadend) this.onloadend(); });
        }
      };

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
        const urlStr = typeof url === 'string' ? url : (url as Request).url;
        if (urlStr.includes('/status')) {
          return {
            ok: true,
            json: () => Promise.resolve({
              jobId: 'job-m3',
              status: 'completed',
              progress: 100,
              resultUrl: 'https://example.com/music.mp3',
            }),
          } as Response;
        }
        return {
          ok: true,
          blob: () => Promise.resolve(new Blob(['audio'], { type: 'audio/mpeg' })),
        } as Response;
      });

      renderHook(() => useGenerationPolling());

      await vi.waitFor(() => {
        expect(mockImportAudio).toHaveBeenCalled();
      });

      // Audio is always imported, but setAudio should NOT be called when autoPlace is false
      expect(mockSetAudio).not.toHaveBeenCalled();

      globalThis.FileReader = origFileReader;
      vi.useFakeTimers();
    });
  });

  // ---------------------------------------------------------------------------
  // Synchronous DALL-E sprite (#9734): the finished image arrives inline on the
  // job as `resultUrl`; it is imported directly, and the status round-trip that
  // would corrupt/overflow a base64 payload in the `?jobId=` query string is
  // skipped entirely.
  // ---------------------------------------------------------------------------
  describe('inline synchronous result (#9734)', () => {
    it('imports the inline resultUrl without ever hitting the status route', async () => {
      const BASE64 = `data:image/png;base64,${'A'.repeat(2048)}`;
      mockJobs['sync1'] = makeJob('sync1', {
        type: 'sprite',
        status: 'pending',
        resultUrl: BASE64,
        autoPlace: true,
        targetEntityId: 'ent-sync',
        prompt: 'a hero',
      });

      vi.stubGlobal('FileReader', class {
        onloadend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        result = 'data:image/png;base64,SYNC';
        readAsDataURL = vi.fn().mockImplementation(function (this: { onloadend: (() => void) | null }) {
          if (this.onloadend) this.onloadend();
        });
      });

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({
        ok: true,
        blob: () => Promise.resolve(new Blob(['sprite'], { type: 'image/png' })),
      } as Response));

      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });

      // The poller NEVER contacts the status route — the base64 image would
      // corrupt/overflow the query string. Any fetch it made was the direct
      // download of the inline image.
      for (const call of fetchSpy.mock.calls) {
        const url = typeof call[0] === 'string' ? call[0] : (call[0] as Request).url;
        expect(url).not.toContain('/status');
        expect(url).not.toContain('jobId=');
      }
      // The download targeted the inline data URL, and the sprite was imported.
      expect(fetchSpy).toHaveBeenCalledWith(BASE64);
      expect(mockLoadTexture).toHaveBeenCalledWith(
        'data:image/png;base64,SYNC',
        'TestAsset',
        'ent-sync',
        'base_color',
        expect.any(String),
      );
      expect(mockUpdateJob).toHaveBeenCalledWith('sync1', expect.objectContaining({
        status: 'completed',
        resultUrl: BASE64,
      }));

      vi.unstubAllGlobals();
      fetchSpy.mockRestore();
    });
  });

  // ---------------------------------------------------------------------------
  // jobId encoding (#9734): the status route reads jobId via
  // searchParams.get(), which url-decodes, so the poller must encodeURIComponent
  // it — a raw '+' would otherwise decode to a space.
  // ---------------------------------------------------------------------------
  describe('jobId query encoding (#9734)', () => {
    it('percent-encodes reserved characters in the jobId before polling', async () => {
      mockJobs['enc'] = makeJob('enc', {
        type: 'model',
        jobId: 'pred+id/x=y',
        status: 'processing',
      });
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
        mockFetchResponse({ jobId: 'pred+id/x=y', status: 'processing', progress: 10 }),
      );

      renderHook(() => useGenerationPolling());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });

      const url = fetchSpy.mock.calls[0][0] as string;
      // Encoded: '+' -> %2B, '/' -> %2F, '=' -> %3D. A raw '+' would decode to a
      // space on the status route and corrupt the id.
      expect(url).toContain('jobId=pred%2Bid%2Fx%3Dy');
      expect(url).not.toContain('jobId=pred+id/x=y');
      fetchSpy.mockRestore();
    });
  });
});
