import { notifyCaptureWorkloadChange } from '@/lib/perf/captureStability';
import { useEffect, useRef, useCallback, useState, useSyncExternalStore } from 'react';
import { logInitEvent, type InitPhase } from '@/lib/initLog';
import { emitStatusEvent } from './useEngineStatus';
import { addBreadcrumb, captureException, setTag } from '@/lib/monitoring/sentry-client';
import { showError } from '@/lib/toast';
import { fetchWasmWithMetrics } from '@/lib/monitoring/cdnAnalytics';
import { GPU_INIT_TIMEOUT_MS, WASM_FETCH_TIMEOUT_MS } from '@/lib/config/timeouts';
import { withTimeout } from '@/lib/async/withTimeout';
import { clearDownloadProgress, setDownloadProgress, setDownloadState } from '@/lib/wasm/downloadProgress';
import { DownloadChangedError, DownloadFailedError } from '@/lib/wasm/steadyDownload';
import { checkCommandBatch, checkCommandPayload } from '@/lib/engine/commandPayloadGuard';
import { resetPlayTickSnapshot } from '@/hooks/events/playTickSnapshot';

/** Loading progress state exported for UI components to display progress feedback. */
export type LoadingPhase = 'idle' | 'detecting' | 'downloading' | 'initializing' | 'ready' | 'error';

export interface LoadingState {
  phase: LoadingPhase;
  progress?: number;
  error?: string;
}

// Re-export for backwards compatibility (tests import from this module)
export { GPU_INIT_TIMEOUT_MS, WASM_FETCH_TIMEOUT_MS } from '@/lib/config/timeouts';

let currentLoadingState: LoadingState = { phase: 'idle' };
type LoadingStateListener = (state: LoadingState) => void;
const loadingListeners: Set<LoadingStateListener> = new Set();

function setLoadingState(state: LoadingState): void {
  currentLoadingState = state;
  loadingListeners.forEach((listener) => listener(state));
}

/** Hook to subscribe to WASM loading progress state. */
export function useLoadingState(): LoadingState {
  return useSyncExternalStore(
    (onStoreChange) => {
      loadingListeners.add(onStoreChange);
      return () => { loadingListeners.delete(onStoreChange); };
    },
    () => currentLoadingState,
    () => currentLoadingState,
  );
}

export interface CommandResponse {
  success: boolean;
  error?: string | undefined;
  /**
   * Set only by a dispatcher that CAUGHT a throw from the engine call and
   * answered with `success: false` instead of rethrowing. It separates "the
   * engine said no" from "the engine threw, and may already have acted":
   * `handle_command` dispatches the command before it serializes its answer,
   * and the `Err` it returns after dispatching comes from that serialization
   * (`engine/src/bridge/mod.rs`); a panic part-way through a handler throws
   * too. A caller that must not treat an unknown outcome as a refusal reads
   * this. The engine's own answer never carries it.
   */
  threw?: true;
}

export interface BatchResult {
  success: boolean;
  results: CommandResponse[];
  /**
   * The batch counterpart of {@link CommandResponse.threw}: the engine call
   * threw, so `results` is empty and says nothing about which commands ran.
   * `handle_command_batch` runs the whole batch before it serializes the
   * answers, so every command in it may have taken effect. Absent when the
   * batch was never sent (too long, or no engine entry point).
   */
  threw?: true;
}

export type WasmModule = {
  init_engine: (canvasId: string) => void;
  handle_command: (command: string, payload: unknown) => unknown;
  handle_command_batch: (batch: unknown) => unknown;
  set_init_callback: (callback: (phase: string, message?: string, error?: string) => void) => void;
  set_event_callback: (callback: (event: unknown) => void) => void;
  /**
   * Arm/disarm per-frame system-timing emission (performance.FR-1.OP-01).
   * Optional: engine bundles built before #9880 do not export it, so every
   * caller must optional-chain the call.
   */
  set_system_timing_capture?: (active: boolean) => void;
};

let wasmModule: WasmModule | null = null;
let initPromise: Promise<WasmModule> | null = null;

/**
 * The engine's WebAssembly linear memory, from the wasm-bindgen init output.
 * Read by the performance capture to report WASM memory (#10013); null until an
 * engine module has initialised, and again after a reset or crash.
 */
let engineWasmMemory: { buffer: { byteLength: number } } | null = null;

/**
 * Performance-timeline mark set the first time the engine reports ready. Its
 * `startTime` is milliseconds since navigation start: the editor capture's
 * first-interactive time (`lib/perf/editorCapture.ts`, #10013).
 */
export const ENGINE_READY_MARK = 'forge:engine-ready';

/**
 * Milliseconds from navigation start to the engine first reporting ready.
 * @returns The mark's start time, or `'unknown'` when the engine has not become
 *   ready in this page (or the browser has no performance timeline).
 */
export function getEngineReadyMs(): number | 'unknown' {
  try {
    const mark = performance.getEntriesByName(ENGINE_READY_MARK, 'mark')[0];
    return mark && Number.isFinite(mark.startTime) ? Math.round(mark.startTime * 10) / 10 : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** The running engine's WebAssembly memory, or null when none is loaded. */
export function getEngineWasmMemory(): { buffer: { byteLength: number } } | null {
  return engineWasmMemory;
}
let panicInterceptorInstalled = false;

// --- Engine snapshot provider (registered by editorStore for crash diagnostics) ---
type EngineSnapshotProvider = () => Record<string, unknown>;
let _engineSnapshotProvider: EngineSnapshotProvider | null = null;

/**
 * Register a synchronous provider that returns a snapshot of editor state.
 * Called by `installPanicInterceptor` to enrich WASM crash reports with scene
 * context (entity count, selection, undo state, recent commands). Must be
 * sync — the panic path runs inside `console.error`, which is invoked on the
 * stack frame of the panicking caller. Async lookups would race the crash.
 */
export function setEngineSnapshotProvider(provider: EngineSnapshotProvider | null): void {
  _engineSnapshotProvider = provider;
}

function snapshotEngineState(): Record<string, unknown> {
  if (!_engineSnapshotProvider) return {};
  try {
    return _engineSnapshotProvider();
  } catch {
    return { snapshotError: 'provider threw' };
  }
}

// --- Engine crash state (module-level for cross-component access) ---
let _engineCrashed = false;
let _engineCrashMessage: string | null = null;
type CrashListener = (message: string) => void;
const _crashListeners = new Set<CrashListener>();

/** Subscribe to engine crash events. Returns an unsubscribe function. */
export function onEngineCrash(listener: CrashListener): () => void {
  _crashListeners.add(listener);
  return () => { _crashListeners.delete(listener); };
}

/** Whether the WASM engine has crashed and not yet recovered. */
export function isEngineCrashed(): boolean {
  return _engineCrashed;
}

/** The panic message from the last WASM crash, or null if none. */
export function getEngineCrashMessage(): string | null {
  return _engineCrashMessage;
}

/** Mark the engine as crashed and notify all listeners. */
function setEngineCrashed(message: string): void {
  notifyCaptureWorkloadChange();
  _engineCrashed = true;
  _engineCrashMessage = message;
  wasmModule = null;
  engineWasmMemory = null;
  notifyEngineReset();
  for (const listener of _crashListeners) {
    try { listener(message); } catch { /* prevent listener errors from breaking the loop */ }
  }
}

/** Clear crash state (used after recovery). */
function clearEngineCrash(): void {
  _engineCrashed = false;
  _engineCrashMessage = null;
}

// --- Recovery signal (allows useEngine hook to re-trigger onReady after recovery) ---
let _recoveryCount = 0;
type RecoveryListener = () => void;
const _recoveryListeners = new Set<RecoveryListener>();

function signalRecoveryComplete(): void {
  _recoveryCount++;
  for (const listener of _recoveryListeners) {
    try { listener(); } catch { /* prevent listener errors from breaking the loop */ }
  }
}

/** Subscribe to engine recovery completions. Returns an unsubscribe function. */
export function onEngineRecovered(listener: RecoveryListener): () => void {
  _recoveryListeners.add(listener);
  return () => { _recoveryListeners.delete(listener); };
}

/** Recovery can reinitialize the same cached module object, so its identity is not a lifetime. */
export function getEngineRecoveryCount(): number {
  return _recoveryCount;
}

/**
 * Install a global interceptor for WASM panics.
 * After detecting a panic, sets engineCrashed state so components can react.
 *
 * Catches panics from two sources:
 * 1. console.error from Rust's `console_error_panic_hook` (panicked at / wasm-bindgen)
 * 2. Unhandled RuntimeError from WASM traps (out-of-bounds, unreachable, etc.)
 */
function installPanicInterceptor(): void {
  if (panicInterceptorInstalled || typeof window === 'undefined') return;
  panicInterceptorInstalled = true;

  // Source 1: console.error from Rust panic hook
  const originalConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    originalConsoleError.apply(console, args);

    const msg = args.map(a => (typeof a === 'string' ? a : String(a))).join(' ');
    if (msg.includes('panicked at') || msg.includes('wasm-bindgen')) {
      captureException(new Error(`WASM panic: ${msg.slice(0, 500)}`), {
        source: 'console_error_panic_hook',
        fullMessage: msg.slice(0, 2000),
        engineBackend: resolvedBackend,
        engineState: snapshotEngineState(),
      });
      setEngineCrashed(msg.slice(0, 500));
    }
  };

  // Source 2: Unhandled RuntimeError from WASM traps (unreachable, OOB, etc.)
  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    if (reason instanceof WebAssembly.RuntimeError || (reason instanceof Error && reason.message.includes('unreachable'))) {
      const msg = reason instanceof Error ? reason.message : String(reason);
      captureException(new Error(`WASM RuntimeError: ${msg.slice(0, 500)}`), {
        source: 'unhandled_wasm_runtime_error',
        fullMessage: msg.slice(0, 2000),
        engineBackend: resolvedBackend,
        engineState: snapshotEngineState(),
      });
      if (!_engineCrashed) {
        setEngineCrashed(`WASM RuntimeError: ${msg.slice(0, 500)}`);
      }
    }
  });
}

function emitEvent(phase: InitPhase, message?: string, error?: string) {
  const event = logInitEvent(phase, message, error);
  emitStatusEvent(event);
}

// Re-exported from a leaf module so the public /play bundle can bound its own
// engine init without importing this hook's dependency graph.
export { withTimeout } from '@/lib/async/withTimeout';

/** Detect whether the browser supports WebGPU. */
function detectWebGPU(): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator;
}

/**
 * Request a WebGPU adapter + device with a timeout.
 * Returns true if WebGPU is available and the device was acquired successfully.
 * Returns false if WebGPU is not supported or device init fails/times out.
 */
export async function probeWebGPU(): Promise<boolean> {
  if (!detectWebGPU()) return false;

  try {
    const adapter = await withTimeout(
      navigator.gpu.requestAdapter(),
      GPU_INIT_TIMEOUT_MS,
      'WebGPU adapter request',
    );
    if (!adapter) return false;

    const device = await withTimeout(
      adapter.requestDevice(),
      GPU_INIT_TIMEOUT_MS,
      'WebGPU device request',
    );
    // Clean up the device immediately -- the engine will create its own
    device.destroy();
    return true;
  } catch {
    return false;
  }
}

/**
 * Base URL for WASM engine files. When NEXT_PUBLIC_ENGINE_CDN_URL is set
 * (e.g. "https://engine.spawnforge.ai"), files are loaded from the CDN.
 * Otherwise falls back to same-origin paths (local dev / self-hosted).
 *
 * When NEXT_PUBLIC_ENGINE_VERSION is also set (a git SHA injected at build
 * time), files are served from a versioned path
 * (e.g. "https://engine.spawnforge.ai/<sha>/engine-pkg-webgpu/") which
 * carries immutable Cache-Control headers uploaded by upload-wasm-to-r2.sh.
 * Without a version the /latest/ alias is used, which has a short TTL.
 */
const ENGINE_CDN_BASE = (process.env.NEXT_PUBLIC_ENGINE_CDN_URL ?? '').replace(/\/+$/, '');
const ENGINE_VERSION = (process.env.NEXT_PUBLIC_ENGINE_VERSION ?? '').trim();
/** Resolved prefix: "<cdn>/<version>" or "<cdn>/latest" or "" for same-origin. */
const ENGINE_CDN_ROOT = ENGINE_CDN_BASE
  ? ENGINE_VERSION
    ? `${ENGINE_CDN_BASE}/${ENGINE_VERSION}`
    : `${ENGINE_CDN_BASE}/latest`
  : '';

/**
 * Return ordered list of base paths for WASM loading (#8247).
 * Primary: R2 CDN (when configured). Fallback: same-origin (Vercel static).
 * Both JS glue and WASM binary MUST come from the same origin.
 */
export function getWasmBasePaths(backend: 'webgpu' | 'webgl2'): string[] {
  const paths: string[] = [];
  if (ENGINE_CDN_ROOT) {
    paths.push(`${ENGINE_CDN_ROOT}/engine-pkg-${backend}/`);
  }
  // Same-origin fallback (served from web/public/ via Vercel)
  paths.push(`/engine-pkg-${backend}/`);
  return paths;
}

export interface WasmManifest {
  wasmHash: string;
  jsHash: string;
  buildId: string;
  /** Unpacked size of the engine file. Absent in manifests from before #10688. */
  wasmBytes?: number;
}

/**
 * Fetch wasm-manifest.json from the given base path.
 * Returns null when absent (local dev, legacy deployments). Never throws.
 * Backward-compatible: reads legacy `hash` field when `wasmHash` is absent.
 */
export async function fetchWasmManifest(basePath: string, signal?: AbortSignal): Promise<WasmManifest | null> {
  try {
    // DOM's RequestInit.signal is `AbortSignal | null` (no `| undefined`);
    // conditional spread omits the key when this function received none.
    const res = await fetch(`${basePath}wasm-manifest.json`, {
      ...(signal !== undefined ? { signal } : {}),
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      wasmHash?: string;
      jsHash?: string;
      buildId?: string;
      hash?: string;
      wasmBytes?: unknown;
    };
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a manifest can legitimately carry an empty-string hash (legacy/malformed build output); that must fall back to the legacy `hash` field exactly like a missing one does
    const wasmHash = data.wasmHash || data.hash || '';
    if (!wasmHash) return null;
    const jsHash = data.jsHash ?? '';
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- an empty-string buildId is a real manifest shape (see useEngine.test.ts "uses wasmHash as buildId when buildId is empty string"); ?? would leave it blank instead of falling back to wasmHash
    const buildId = data.buildId || wasmHash;
    const wasmBytes = typeof data.wasmBytes === 'number' && data.wasmBytes > 0 ? data.wasmBytes : undefined;
    return { wasmHash, jsHash, buildId, ...(wasmBytes !== undefined && { wasmBytes }) };
  } catch {
    return null;
  }
}

/**
 * The size to measure the download against. The browser unpacks the file on the way, so the
 * `Content-Length` of a packed answer is far too small; a manifest states the unpacked size.
 */
function unpackedSize(manifest: WasmManifest | null, response: Response): number | null {
  if (manifest?.wasmBytes) return manifest.wasmBytes;
  const length = Number(response.headers.get('content-length') ?? '0');
  return length > 0 && !response.headers.has('content-encoding') ? length : null;
}

/**
 * A path that names the commit its engine was built from. What is there never changes. The engine
 * server shows the page neither ETag nor Last-Modified, so without this every break would start over.
 */
const IMMUTABLE_PATH = /\/[0-9a-f]{40}\//;

/** The most an engine file may have when no manifest states its size. It has about 100 MB unpacked. */
const MAX_ENGINE_BYTES = 200_000_000;

async function loadWasmFromPath(
  basePath: string,
  jsFile: string,
  wasmFile: string,
  signal?: AbortSignal,
  onProgress?: (pct: number) => void,
  freshStarts = 2,
): Promise<WasmModule> {
  const manifest = await fetchWasmManifest(basePath, signal);
  const buildId = manifest?.buildId;
  if (buildId) setTag('wasm.buildId', buildId);

  const jsUrl = buildId ? `${basePath}${jsFile}?v=${buildId}` : `${basePath}${jsFile}`;
  const wasm = await import(/* webpackIgnore: true */ jsUrl);

  const wasmUrl = buildId ? `${basePath}${wasmFile}?v=${buildId}` : `${basePath}${wasmFile}`;

  const backend: 'webgpu' | 'webgl2' = basePath.includes('webgpu') ? 'webgpu' : 'webgl2';

  // The download has no limit of its own, only one for standing still (#10688). The compiler
  // reads along, and gets its limit once the last byte is there.
  let total: number | null = null;
  let failure: unknown;
  let finish: () => void = () => undefined;
  const downloaded = new Promise<void>((resolve) => { finish = resolve; });
  const response = await fetchWasmWithMetrics(wasmUrl, backend, performance.now(), {
    signal,
    maxBytes: manifest?.wasmBytes ?? MAX_ENGINE_BYTES,
    immutable: IMMUTABLE_PATH.test(basePath),
    onRetry: () => setDownloadState('retrying'),
    onProgress: (received) => {
      setDownloadProgress(received, total);
      onProgress?.(total ? Math.min(Math.round((received / total) * 100), 99) : 0);
    },
    onDone: () => { setDownloadState('done'); finish(); },
    onFailed: (error) => { failure = error; finish(); },
  });
  total = unpackedSize(manifest, response);

  const compiled = Promise.resolve(wasm.default(response));
  let initOutput: { memory?: { buffer?: { byteLength?: unknown } } } | undefined;
  try {
    await Promise.race([downloaded, compiled]);
    initOutput = (await withTimeout(compiled, WASM_FETCH_TIMEOUT_MS, 'WASM compile')) as typeof initOutput;
  } catch (error) {
    if (failure instanceof DownloadChangedError && freshStarts > 0) {
      // Another build is there now: take its manifest, its script and its engine, all three.
      setDownloadState('retrying');
      return loadWasmFromPath(basePath, jsFile, wasmFile, signal, onProgress, freshStarts - 1);
    }
    // The compiler reports a broken download as an error of its own.
    throw failure ?? error;
  }
  const memory = initOutput?.memory;
  engineWasmMemory =
    memory && memory.buffer && typeof memory.buffer.byteLength === 'number'
      ? (memory as { buffer: { byteLength: number } })
      : null;

  const mod = wasm as unknown as WasmModule;
  if (mod.set_init_callback) {
    mod.set_init_callback((phase: string, message?: string, error?: string) => {
      emitEvent(phase as InitPhase, message, error);
    });
  }
  return mod;
}

const PREFERRED_BACKEND_KEY = 'forge:preferred-backend';

/**
 * Persist a backend preference that survives page reload.
 * Pass 'webgpu' to force WebGPU, or 'webgl2' to force WebGL2.
 * To clear the preference (revert to auto-detection), call
 * `localStorage.removeItem('forge:preferred-backend')` directly.
 */
export function setPreferredBackend(backend: string): void {
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(PREFERRED_BACKEND_KEY, backend);
  }
}

let loadAbortController: AbortController | null = null;
/** Actual rendering backend chosen by loadWasm (not just capability detection). */
let resolvedBackend: 'webgpu' | 'webgl2' = 'webgl2';

/**
 * Read the initialized editor's selected backend, including fallback.
 * @returns WebGPU or WebGL2 when ready; unknown before initialization, after reset or after a crash.
 */
export function getActiveEngineBackend(): 'webgpu' | 'webgl2' | 'unknown' {
  return currentLoadingState.phase === 'ready' && !_engineCrashed ? resolvedBackend : 'unknown';
}

async function loadWasm(): Promise<WasmModule> {
  // Skip WASM loading when engine is explicitly disabled (CI E2E @ui tests)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  if (typeof window !== 'undefined' && (window as any).__SKIP_ENGINE) {
    setLoadingState({ phase: 'error', error: 'Engine loading skipped' });
    throw new Error('Engine loading skipped (__SKIP_ENGINE is set)');
  }
  if (wasmModule) return wasmModule;
  if (initPromise) return initPromise;

  // Intercept WASM panics before loading
  installPanicInterceptor();

  loadAbortController = new AbortController();
  const { signal } = loadAbortController;

  const attempt = (async () => {
    // Phase 1: Detect GPU capability
    setLoadingState({ phase: 'detecting', progress: 0 });

    // Check for a user-set backend preference (e.g. from the WebGL2 fallback button)
    const preferredBackend =
      typeof localStorage !== 'undefined'
        ? localStorage.getItem(PREFERRED_BACKEND_KEY)
        : null;

    const useWebGPU =
      preferredBackend === 'webgl2' ? false : await probeWebGPU();
    const backend = useWebGPU ? 'webgpu' : 'webgl2';
    resolvedBackend = backend;

    setLoadingState({ phase: 'detecting', progress: 100 });

    // Phase 2: Download WASM module — try each base path (CDN then same-origin) (#8247)
    setLoadingState({ phase: 'downloading', progress: 0 });
    emitEvent('wasm_loading', `Fetching WASM module (${backend})...`);

    const jsFile = 'forge_engine.js';
    const wasmFile = 'forge_engine_bg.wasm';

    // Try loading from each base path in order (CDN first, same-origin fallback)
    async function tryLoadFromPaths(targetBackend: 'webgpu' | 'webgl2'): Promise<WasmModule> {
      const paths = getWasmBasePaths(targetBackend);
      let lastErr: Error | null = null;
      let brokenDownload: DownloadFailedError | null = null; // Says more than a backup that is not there.
      for (let i = 0; i < paths.length; i++) {
        const basePath = paths[i];
        const isCdn = basePath.startsWith('http');
        try {
          clearDownloadProgress();
          setLoadingState({ phase: 'downloading', progress: 0 });
          const mod = await loadWasmFromPath(basePath, jsFile, wasmFile, signal, (pct) => {
            setLoadingState({ phase: 'downloading', progress: pct });
          });
          setTag('wasm.source', isCdn ? 'cdn' : 'same-origin');
          setTag('wasm.backend', targetBackend);
          return mod;
        } catch (err) {
          lastErr = err instanceof Error ? err : new Error(String(err));
          // AbortError = user navigated away — rethrow immediately, no fallback
          if (lastErr.name === 'AbortError') throw lastErr;
          if (lastErr instanceof DownloadFailedError) brokenDownload = lastErr;
          // Only emit fallback event when there's another path to try (not on final failure)
          if (i < paths.length - 1) {
            emitEvent('wasm_loading', `CDN load failed, retrying from backup...`);
            addBreadcrumb({ category: 'wasm', message: `Load failed from ${basePath}: ${lastErr.message}`, level: 'warning' });
            // Track CDN fallback for monitoring (#8250)
            import('@/lib/analytics/posthog').then(({ trackEvent, AnalyticsEvent }) => {
              // Strip path from origin (avoid leaking version SHAs to PostHog)
              // Use status code only, not attacker-controllable statusText
              const originHost = (() => { try { return new URL(basePath, window.location.origin).hostname; } catch { return 'unknown'; } })();
              const statusMatch = lastErr?.message?.match(/(\d{3})/);
              trackEvent(AnalyticsEvent.WASM_CDN_FALLBACK, {
                failedOrigin: originHost,
                errorStatus: statusMatch ? Number(statusMatch[1]) : 0,
                backend: targetBackend,
              });
            }).catch(() => { /* analytics non-critical */ });
          }
        }
      }
      throw brokenDownload ?? lastErr!;
    }

    try {
      wasmModule = await tryLoadFromPaths(backend);
      setLoadingState({ phase: 'downloading', progress: 100 });
      emitEvent('wasm_loaded', `WASM JS module loaded (${backend}), initializing...`);

      // Phase 3: Initializing (will transition to 'ready' in useEngine hook)
      setLoadingState({ phase: 'initializing', progress: 0 });
      return wasmModule;
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);

      // If WebGPU failed, try falling back to WebGL2 (all origins). Not when the connection
      // broke: the other engine is just as large and comes over the same line (#10688).
      if (useWebGPU && !(err instanceof DownloadFailedError)) {
        emitEvent('wasm_loading', 'WebGPU load failed, falling back to WebGL2...');
        try {
          wasmModule = await tryLoadFromPaths('webgl2');
          resolvedBackend = 'webgl2';
          setLoadingState({ phase: 'initializing', progress: 0 });
          return wasmModule;
        } catch (fallbackErr) {
          const fallbackMsg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
          emitEvent('error', 'Failed to load both WebGPU and WebGL2 WASM modules', fallbackMsg);
          setLoadingState({ phase: 'error', error: fallbackMsg });
          // Reset so the next mount can try again (PF-585)
          initPromise = null;
          throw fallbackErr;
        }
      }

      emitEvent('error', 'Failed to load WASM module', errorMsg);
      setLoadingState({ phase: 'error', error: errorMsg });
      // Reset so the next mount can try again (PF-585)
      initPromise = null;
      throw err;
    }
  })();

  initPromise = attempt;
  return initPromise;
}

// Editor ownership must be revoked when the engine is reset in-place.
let engineResetListener: (() => void) | null = null;
const engineResetSubscribers = new Set<() => void>();

/** Observe reset even before the event hub has installed a command dispatcher. */
export function onEngineReset(listener: () => void): () => void {
  engineResetSubscribers.add(listener);
  return () => { engineResetSubscribers.delete(listener); };
}
export function setEngineResetListener(listener: (() => void) | null): void {
  engineResetListener = listener;
}
function notifyEngineReset(): void {
  try { engineResetListener?.(); } catch { /* Keep engine recovery independent of UI subscriber errors. */ }
  for (const listener of engineResetSubscribers) {
    try { listener(); } catch { /* Isolate lifecycle subscribers. */ }
  }
}

// Reset for retry
export function resetEngine(): void {
  notifyEngineReset();
  notifyCaptureWorkloadChange();
  if (loadAbortController) {
    loadAbortController.abort();
    loadAbortController = null;
  }
  wasmModule = null;
  initPromise = null;
  engineWasmMemory = null;
  // No engine, no frame. `recoverEngine` reaches here first: the engine it
  // then re-initialises starts from an empty delta cache and emits NO mode
  // event, so the hub's reconstituted Play frame would otherwise survive the
  // crash and have the new run's full first frame merged onto it, keeping
  // entities that no longer exist (#10375, Sentry review on #10390).
  resetPlayTickSnapshot();
  setLoadingState({ phase: 'idle' });
  clearEngineCrash();
}

/**
 * Attempt to recover the WASM engine after a panic without a full page reload.
 *
 * 1. Resets the WASM module
 * 2. Reloads the WASM binary
 * 3. Re-initializes the engine on the existing canvas
 *
 * The Zustand editor store persists in memory, so React components retain
 * scene graph, selection, etc. Components that depend on engine state
 * re-sync via their effects after re-initialization.
 *
 * Returns true if recovery succeeded, false if it failed (caller should
 * fall back to a full page reload).
 */
export async function recoverEngine(canvasId: string): Promise<boolean> {
  try {
    addBreadcrumb({
      category: 'engine',
      message: 'WASM engine recovery attempted',
      level: 'info',
      data: { canvasId },
    });

    // Step 1: Reset module state
    resetEngine();

    // Step 2: Reload WASM
    setLoadingState({ phase: 'downloading', progress: 0 });
    const wasm = await loadWasm();

    // Step 3: Re-initialize on existing canvas
    const canvas = document.getElementById(canvasId);
    if (!canvas) {
      setLoadingState({ phase: 'error', error: 'Canvas not found during recovery' });
      return false;
    }

    setLoadingState({ phase: 'initializing', progress: 0 });
    wasm.init_engine(canvasId);

    // Yield to microtask queue so unhandledrejection handlers can fire
    // before we check crash state. The console.error path is synchronous,
    // but WASM traps that surface via unhandledrejection are async.
    await new Promise<void>((resolve) => queueMicrotask(resolve));

    // Guard: if a new crash occurred during async recovery (e.g. the fresh
    // module panicked immediately), do not dismiss the crash overlay.
    if (_engineCrashed) {
      setLoadingState({ phase: 'error', error: 'Engine crashed again during recovery' });
      return false;
    }

    setLoadingState({ phase: 'ready', progress: 100 });

    // Signal recovery so useEngine hooks can re-trigger onReady
    signalRecoveryComplete();

    return true;
  } catch (err) {
    captureException(err instanceof Error ? err : new Error(String(err)), {
      source: 'recoverEngine',
      phase: 'recovery_failed',
    });
    setLoadingState({ phase: 'error', error: 'Recovery failed — please reload the page' });
    return false;
  }
}

export interface UseEngineOptions {
  onReady?: () => void;
  onError?: (error: Error) => void;
}

/**
 * Send one command, refusing a payload the engine could not survive receiving.
 *
 * Split out of the hook and given the module explicitly because the guard is
 * the interesting part and the hook is not reachable from a test with an engine
 * loaded — `wasmModule` is module-private and only a real WASM load assigns it,
 * so a test of the hook can only ever exercise the not-initialized branch above
 * this. That would have left the refusal itself asserted nowhere but by a grep.
 */
export function dispatchGuarded<T = unknown>(
  module: WasmModule,
  command: string,
  payload: unknown,
): T | undefined {
  // Bounded before the call, not inside the engine: `handle_command`
  // receives this through `serde_wasm_bindgen`, which walks the value
  // recursively to build what the Rust guard then checks — so a payload
  // deep enough to overflow the stack traps during that walk, before any
  // engine code runs. On wasm32 that trap is unrecoverable.
  const tooBig = checkCommandPayload(command, payload);
  if (tooBig) {
    console.error(`Refused command '${command}': ${tooBig}`);
    // The shape the engine itself would have answered with, had the payload
    // reached it. Callers here read `handle_command`'s `CommandResponse`.
    return { success: false, error: tooBig } as T;
  }
  try {
    return module.handle_command(command, payload) as T;
  } catch (err) {
    const cmdError = err instanceof Error ? err : new Error(String(err));
    captureException(cmdError, {
      phase: 'handle_command',
      command,
      payload: typeof payload === 'object' ? (() => { try { return JSON.stringify(payload).slice(0, 500); } catch { return '[unserializable]'; } })() : String(payload),
    });
    throw err;
  }
}

/** The batch counterpart of {@link dispatchGuarded}, split out for the same reason. */
export function dispatchGuardedBatch(
  module: WasmModule,
  commands: Array<{ command: string; payload?: unknown }>,
): BatchResult {
  // The whole envelope, not each payload in turn: a batch crosses into WASM
  // as one value, so it is the envelope that gets walked recursively.
  const tooBig = checkCommandBatch(commands);
  if (tooBig) {
    console.error(`Refused command batch: ${tooBig}`);
    return {
      success: false,
      // One result per command, in order — callers index into this array,
      // so a short one reads as success for whatever fell off the end.
      results: commands.map(() => ({ success: false, error: tooBig })),
    };
  }
  try {
    const results = module.handle_command_batch(commands) as CommandResponse[];
    return {
      success: results.every((r) => r.success),
      results,
    };
  } catch (err) {
    const batchError = err instanceof Error ? err : new Error(String(err));
    captureException(batchError, {
      phase: 'handle_command_batch',
      batchSize: commands.length,
    });
    // `threw`: the engine may have run the batch before its answer failed.
    return { success: false, results: [], threw: true };
  }
}

export function useEngine(canvasId: string, options?: UseEngineOptions) {
  const [isReady, setIsReady] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  // Ownership of the initialization in flight (#10208). One object per
  // effect run: `cancelled` retires an attempt that never reached
  // `init_engine` (StrictMode replay, unmount, canvas change while loading),
  // `started` marks one that did — Bevy owns that canvas from then on and no
  // later effect run may start a second. A plain boolean could not tell the
  // two apart: it stayed set through the replay's cleanup, so the second run
  // returned early while the first continuation had been cancelled, and the
  // engine never initialized in development.
  const attemptRef = useRef<{ cancelled: boolean; started: boolean } | null>(null);
  const onReadyRef = useRef(options?.onReady);
  const onErrorRef = useRef(options?.onError);

  // Keep refs updated
  useEffect(() => {
    onReadyRef.current = options?.onReady;
    onErrorRef.current = options?.onError;
  }, [options?.onReady, options?.onError]);

  useEffect(() => {
    // An attempt that reached `init_engine` owns the canvas for the life of
    // this hook; re-entering init_engine on a live Bevy app is not supported.
    if (attemptRef.current?.started) return;

    // SSR guard
    if (typeof document === 'undefined') return;

    const canvas = document.getElementById(canvasId);
    if (!canvas) {
      emitEvent('error', 'Canvas element not found', `No element with id="${canvasId}"`);
      return;
    }

    const attempt = { cancelled: false, started: false };
    attemptRef.current = attempt;

    loadWasm()
      .then((wasm) => {
        // Retired before the module arrived: a replayed, unmounted or
        // re-targeted effect run. Its successor (if any) owns the canvas.
        if (attempt.cancelled) return;
        attempt.started = true;
        emitEvent('engine_starting', `Calling init_engine("${canvasId}")`);

        // Set Sentry context for all subsequent errors in this session
        setTag('engine.backend', resolvedBackend);
        setTag('engine.canvas', canvasId);

        try {
          wasm.init_engine(canvasId);
          // Note: For Bevy on WASM, init_engine may not return immediately
          // The 'ready' event will be emitted from Rust when first frame renders
          setIsReady(true);
          setLoadingState({ phase: 'ready', progress: 100 });
          // Expose readiness flag for E2E tests (Playwright)
          if (typeof window !== 'undefined') {
            (window as unknown as Record<string, unknown>).__FORGE_ENGINE_READY = true;
          }
          // First-interactive mark for the performance capture: only the first
          // ready in this page, so a later recovery cannot move it.
          try {
            if (performance.getEntriesByName(ENGINE_READY_MARK, 'mark').length === 0) {
              performance.mark(ENGINE_READY_MARK);
            }
          } catch {
            // No performance timeline: first interactive stays unknown.
          }
          // Track editor session start (non-critical analytics)
          import('@/lib/analytics/posthog').then(({ trackEvent, AnalyticsEvent }) => {
            trackEvent(AnalyticsEvent.EDITOR_SESSION_STARTED, {
              backend: resolvedBackend,
            });
          }).catch(() => { /* analytics non-critical */ });
          onReadyRef.current?.();
        } catch (err) {
          const engineError = err instanceof Error ? err : new Error(String(err));
          emitEvent('error', 'Engine initialization failed', engineError.message);
          setLoadingState({ phase: 'error', error: engineError.message });
          captureException(engineError, {
            phase: 'init_engine',
            canvasId,
            backend: resolvedBackend,
          });
          setError(engineError);
          onErrorRef.current?.(engineError);
          // init_engine threw before Bevy took the canvas: a later effect
          // run may try again.
          attempt.started = false;
          if (attemptRef.current === attempt) attemptRef.current = null;
        }
      })
      .catch((err) => {
        if (attempt.cancelled) return;
        if (attemptRef.current === attempt) attemptRef.current = null;
        const loadError = err instanceof Error ? err : new Error(String(err));
        // AbortError is raised when the user navigates away mid-load. It is not
        // a real failure — suppress the error toast and Sentry capture. (#7689)
        if (loadError.name === 'AbortError') {
          return;
        }
        captureException(loadError, {
          phase: 'wasm_load',
          backend: resolvedBackend,
          cdnBase: ENGINE_CDN_ROOT || '(same-origin)',
          engineVersion: ENGINE_VERSION || 'latest',
        });
        if (!loadError.message.includes('__SKIP_ENGINE')) {
          showError('Engine failed to load. Please refresh the page.');
        }
        setError(loadError);
        onErrorRef.current?.(loadError);
      });

    return () => {
      // Before init_engine: this run is obsolete. Retire it and release
      // ownership so the next run (StrictMode's replay, or a new canvas)
      // starts its own attempt; the shared load promise is reused, so
      // nothing is downloaded twice. After init_engine: Bevy owns the
      // canvas, so the attempt stays and the next run returns early.
      if (attempt.started) return;
      attempt.cancelled = true;
      if (attemptRef.current === attempt) attemptRef.current = null;
    };
  }, [canvasId]);

  // Re-trigger onReady after successful engine recovery (recoverEngine bypasses
  // the initialization effect above, so the hook must listen for recovery separately)
  useEffect(() => {
    return onEngineRecovered(() => {
      setIsReady(true);
      setError(null);
      onReadyRef.current?.();
    });
  }, []);

  const sendCommand = useCallback(
    <T = unknown>(command: string, payload: unknown): T | undefined => {
      if (!wasmModule) {
        console.warn('Engine not initialized');
        return undefined;
      }
      return dispatchGuarded<T>(wasmModule, command, payload);
    },
    []
  );

  const sendCommandBatch = useCallback(
    (commands: Array<{ command: string; payload?: unknown }>): BatchResult => {
      if (!wasmModule) {
        console.warn('Engine not initialized');
        return { success: false, results: [] };
      }
      return dispatchGuardedBatch(wasmModule, commands);
    },
    [],
  );

  return { isReady, error, sendCommand, sendCommandBatch, wasmModule };
}

// Export for use by other hooks
export { wasmModule, loadWasm };

// Getter for wasmModule (for hooks that need it outside of React context)
export function getWasmModule(): WasmModule | null {
  return wasmModule;
}
