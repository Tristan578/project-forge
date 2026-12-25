// @vitest-environment jsdom
/**
 * `useEngine` with its real download: only the network, the engine's script and the GPU are stand-ins (#10688).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { EDITOR_CANVAS_ID } from '@/lib/engine/canvasId';

vi.mock('@/lib/initLog', () => ({ logInitEvent: vi.fn() }));
vi.mock('@/hooks/useEngineStatus', () => ({ emitStatusEvent: vi.fn() }));
vi.mock('@/lib/toast', () => ({ showError: vi.fn() }));
vi.mock('@/lib/monitoring/sentry-client', () => ({ captureException: vi.fn(), addBreadcrumb: vi.fn(), setTag: vi.fn() }));
vi.mock('@/lib/analytics/posthog', () => ({ trackEvent: vi.fn(), AnalyticsEvent: { EDITOR_SESSION_STARTED: 'editor_session_started' } }));

const VERSION = '0123456789abcdef0123456789abcdef01234567';
const PARTS = 40;
const PART = new Uint8Array(1_000_000);
const EVERY_MS = 5000;
const FIXTURES = '/src/hooks/__tests__/fixtures';

/** The engine's own start: like the real one, it reads the file to its end. */
const compile = vi.fn(async (response: Response) => { compiledBytes = (await response.arrayBuffer()).byteLength; });
const init = vi.fn();
let compiledBytes = 0;

const script = () => ({
  default: compile, init_engine: init, set_init_callback: vi.fn(),
  set_event_callback: vi.fn(), handle_command: vi.fn(), handle_command_batch: vi.fn(),
});

/** One part every five seconds; after `silentAfter` parts nothing more. No header to compare, like the real server. */
function slowFile(silentAfter = Infinity): Response {
  let sent = 0;
  return new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= silentAfter) return new Promise<void>(() => undefined);
      return new Promise<void>((resolve) => {
        // eslint-disable-next-line no-restricted-syntax -- the clock is fake; the server is the one that waits
        setTimeout(() => {
          sent += 1;
          controller.enqueue(PART);
          if (sent === PARTS) controller.close();
          resolve();
        }, EVERY_MS);
      });
    },
  }, { highWaterMark: 0 }));
}

async function open(version: string, files: Response[]) {
  vi.stubEnv('NEXT_PUBLIC_ENGINE_CDN_URL', FIXTURES);
  vi.stubEnv('NEXT_PUBLIC_ENGINE_VERSION', version);
  vi.resetModules();
  vi.doMock(`${FIXTURES}/latest/engine-pkg-webgpu/forge_engine.js`, script);
  vi.doMock(`${FIXTURES}/${VERSION}/engine-pkg-webgpu/forge_engine.js`, script);
  const asked: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('.json')) return Response.json({ wasmBytes: PARTS * PART.byteLength });
    asked.push(url);
    return files.shift() ?? new Response(null, { status: 404 });
  }));
  const engine = await import('../useEngine');
  const { useDownloadProgress } = await import('@/lib/wasm/downloadProgress');
  const shown: number[] = [];
  const page = renderHook(() => {
    const progress = useDownloadProgress();
    if (progress && shown.at(-1) !== progress.receivedBytes) shown.push(progress.receivedBytes);
    return engine.useEngine(EDITOR_CANVAS_ID);
  });
  const settled = () => page.result.current.isReady || page.result.current.error !== null;
  let seconds = 0;
  for (; !settled() && seconds < 900; seconds += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
      await new Promise((resolve) => setImmediate(resolve)); // Imports need the real event loop.
    });
  }
  return { result: page.result.current, asked, shown, seconds, engine };
}

describe('useEngine on a slow connection', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    vi.clearAllMocks();
    compiledBytes = 0;
    const canvas = document.createElement('canvas');
    canvas.id = EDITOR_CANVAS_ID;
    document.body.append(canvas);
    vi.stubGlobal('navigator', {
      gpu: { requestAdapter: async () => ({ requestDevice: async () => ({ destroy: vi.fn() }) }) },
    });
  });
  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('starts after a slow, steady download of more than three minutes, and shows it moving', async () => {
    const { result, asked, shown, seconds } = await open(VERSION, [slowFile()]);
    expect(result.error).toBeNull();
    expect(result.isReady).toBe(true);
    expect(init).toHaveBeenCalledTimes(1);
    expect(seconds).toBeGreaterThanOrEqual((PARTS * EVERY_MS) / 1000);
    expect(asked).toHaveLength(1);
    expect(shown).toEqual(Array.from({ length: PARTS }, (_, index) => (index + 1) * PART.byteLength));
  });

  it('goes on after a standstill when the address names a version, though no header can be compared', async () => {
    const { result, asked } = await open(VERSION, [slowFile(10), slowFile()]);
    expect(result.isReady).toBe(true);
    expect(asked).toHaveLength(2);
    expect(compile).toHaveBeenCalledTimes(1);
    expect(compiledBytes).toBe(PARTS * PART.byteLength);
  });

  it('starts over after a standstill at an address without a version', async () => {
    // The second answer cannot be joined; the third one belongs to the fresh start.
    const { result, asked } = await open('', [slowFile(10), slowFile(), slowFile()]);
    expect(result.isReady).toBe(true);
    expect(asked).toHaveLength(3);
    expect(compile).toHaveBeenCalledTimes(2);
    expect(compiledBytes).toBe(PARTS * PART.byteLength);
  });
});
