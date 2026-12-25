/**
 * A download that takes as long as it takes, and ends only when it stands still (#10688).
 *
 * The engine is about 14 MB. A limit on the whole download shut out everyone below about
 * 4 Mbit/s, however steadily the bytes arrived.
 */

import { withTimeout } from '@/lib/async/withTimeout';
import { WASM_FETCH_TIMEOUT_MS } from '@/lib/config/timeouts';

/** How long a download may go without a single byte before it is ended and tried again. */
export const DOWNLOAD_STALL_TIMEOUT_MS = 30_000;

/** What the page tells the person, so in plain words. */
export const DOWNLOAD_FAILED_MESSAGE = 'The engine could not be downloaded. Check your internet connection, then press Retry.';

/** Every attempt broke off or stood still. The server did not refuse the file. */
export class DownloadFailedError extends Error {
  constructor(cause: unknown) {
    super(DOWNLOAD_FAILED_MESSAGE, { cause });
    this.name = 'DownloadFailedError';
  }
}

export interface DownloadOptions {
  signal?: AbortSignal | undefined;
  maxAttempts?: number;
  stallTimeoutMs?: number;
  /** Bytes that the running attempt has received, unpacked. Starts again at 0 with each attempt. */
  onProgress?: (receivedBytes: number) => void;
  /** The last byte has been read. */
  onDone?: () => void;
  /** The body ended with this error. A consumer may wrap it in an error of its own. */
  onFailed?: (error: unknown) => void;
}

/** Wait, or stop waiting as soon as the signal aborts. */
function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

/**
 * Fetch a file. A network error, a 5xx answer or a stand-still leads to a new attempt, up to
 * `maxAttempts` in all, also in the middle of the body: the reader of the response then gets the
 * rest without noticing. For files whose content never changes under one address.
 * @param url The file.
 * @param options Limits and callbacks.
 * @returns The response, once its headers are there. Reading its body goes on downloading.
 * @throws `WASM fetch failed: <status>` for an HTTP error, at once for a 4xx.
 * @throws {DownloadFailedError} When every attempt broke off; also as the error of the body.
 */
export async function downloadSteadily(url: string, options: DownloadOptions = {}): Promise<Response> {
  const { signal, onProgress, onDone, onFailed, stallTimeoutMs = DOWNLOAD_STALL_TIMEOUT_MS } = options;
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? 3));
  let attempts = 0;
  let current: AbortController | null = null;

  /** Reject, and end the attempt, when nothing happens for too long. */
  async function unlessStalled<T>(attempt: AbortController, step: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stalled = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error(`No data for ${stallTimeoutMs} ms`);
        reject(error);
        attempt.abort(error);
      }, stallTimeoutMs);
    });
    try {
      return await Promise.race([step, stalled]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function connect(lastError: unknown): Promise<Response> {
    let error = lastError;
    while (attempts < maxAttempts) {
      if (attempts > 0) await pause(1000 * 2 ** (attempts - 1), signal);
      if (signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
      attempts += 1;
      const attempt = new AbortController();
      current = attempt;
      let response: Response;
      try {
        response = await unlessStalled(attempt, fetch(url, { signal: signal ? AbortSignal.any([signal, attempt.signal]) : attempt.signal }));
      } catch (caught) {
        if (signal?.aborted) throw caught;
        error = caught;
        continue;
      }
      if (response.ok) return response;
      error = new Error(`WASM fetch failed: ${response.status} ${response.statusText}`);
      if (response.status < 500) throw error;
    }
    throw error instanceof Error && error.message.startsWith('WASM fetch failed:') ? error : new DownloadFailedError(error);
  }

  const first = await connect(undefined);
  if (!first.body) return first;

  let reader = first.body.getReader();
  let received = 0; // By this attempt.
  let delivered = 0; // To the reader of the response, by all attempts.

  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        try {
          const { done, value } = await unlessStalled(current!, reader.read());
          if (done) {
            if (received < delivered) throw new Error('The new attempt ended too early');
            controller.close();
            onDone?.();
            return;
          }
          received += value.byteLength;
          onProgress?.(received);
          if (received <= delivered) continue; // A new attempt starts at the beginning again.
          controller.enqueue(value.subarray(value.byteLength - (received - delivered)));
          delivered = received;
          return;
        } catch (broken) {
          try {
            if (signal?.aborted) throw broken;
            const next = await connect(broken);
            if (!next.body) throw new DownloadFailedError(broken);
            reader = next.body.getReader();
            received = 0;
            onProgress?.(0);
          } catch (error) {
            onFailed?.(error);
            throw error;
          }
        }
      }
    },
    cancel(reason) {
      current?.abort(reason);
    },
  });

  return new Response(body, { status: first.status, statusText: first.statusText, headers: first.headers });
}

/**
 * Compile a file while it arrives. The download has no limit but the one for standing still, and
 * the compiler gets its own once the last byte is there (#10688).
 * @param download Starts the download with the callbacks that it is given.
 * @param compile Reads the response, such as the `default` of a wasm-bindgen module.
 * @throws What broke the download, and not what the compiler makes of it.
 */
export async function compileSteadily<T>(
  download: (callbacks: Required<Pick<DownloadOptions, 'onDone' | 'onFailed'>>) => Promise<Response>,
  compile: (response: Response) => Promise<T> | T,
): Promise<T> {
  let failure: unknown;
  let finish: () => void = () => undefined;
  const downloaded = new Promise<void>((resolve) => { finish = resolve; });
  const response = await download({ onDone: finish, onFailed: (error) => { failure = error; finish(); } });
  const compiled = Promise.resolve(compile(response));
  try {
    await Promise.race([downloaded, compiled]);
    return await withTimeout(compiled, WASM_FETCH_TIMEOUT_MS, 'WASM compile');
  } catch (error) {
    throw failure ?? error;
  }
}

/**
 * The size to measure the download against. The browser unpacks the file on the way, so the
 * `Content-Length` of a packed answer is far too small; the manifest states the unpacked size.
 */
export function unpackedSize(statedBytes: number | undefined, response: Response): number | null {
  if (statedBytes) return statedBytes;
  const length = Number(response.headers.get('content-length') ?? '0');
  return length > 0 && !response.headers.has('content-encoding') ? length : null;
}
