/**
 * How the engine is downloaded and compiled, for the editor and for published games
 * (#10688, #10712). The download itself is in `steadyDownload.ts`.
 */

import { withTimeout } from '@/lib/async/withTimeout';
import { WASM_FETCH_TIMEOUT_MS } from '@/lib/config/timeouts';
import type { DownloadProgress } from './progressNumbers';
import { DownloadChangedError, type DownloadOptions } from './steadyDownload';

/**
 * A path that names the commit its engine was built from. What is there never changes. The engine
 * server shows the page neither ETag nor Last-Modified, so without this every break would start over.
 */
const IMMUTABLE_PATH = /\/[0-9a-f]{40}\//;
export const isImmutablePath = (basePath: string): boolean => IMMUTABLE_PATH.test(basePath);

/** The most an engine file may have when no manifest states its size. It has about 100 MB unpacked. */
export const MAX_ENGINE_BYTES = 200_000_000;

/** How often another build under the same address is taken from the beginning. */
export const FRESH_STARTS = 2;

/** Hears how far the download is. */
export interface DownloadListener {
  /** Starts again at 0 with each attempt. The size is null when nobody states it. */
  onProgress?: (receivedBytes: number, totalBytes: number | null) => void;
  onState?: (state: Exclude<DownloadProgress['state'], 'running'>) => void;
}

/**
 * The size to measure the download against. The browser unpacks the file on the way, so the
 * `Content-Length` of a packed answer is far too small; a manifest states the unpacked size.
 */
function unpackedSize(statedBytes: number | undefined, response: Response): number | null {
  if (statedBytes) return statedBytes;
  const length = Number(response.headers.get('content-length') ?? '0');
  return length > 0 && !response.headers.has('content-encoding') ? length : null;
}

export interface EngineDownload<T> extends DownloadListener {
  /** The folder of the engine, which says whether the file can change. */
  basePath: string;
  /** The unpacked size from the manifest. */
  statedBytes?: number | undefined;
  /** Starts the download with these options. */
  download: (options: DownloadOptions) => Promise<Response>;
  /** Reads the response: the `default` of the wasm-bindgen module. */
  compile: (response: Response) => Promise<T> | T;
}

/**
 * Compile the engine while it arrives. The download has no limit but the one for standing still,
 * and the compiler gets its own once the last byte is there.
 * @throws What broke the download, and not what the compiler makes of it.
 */
export async function compileEngine<T>({ basePath, statedBytes, download, compile, onProgress, onState }: EngineDownload<T>): Promise<T> {
  let total: number | null = statedBytes ?? null;
  let failure: unknown;
  let finish: () => void = () => undefined;
  const downloaded = new Promise<void>((resolve) => { finish = resolve; });
  const response = await download({
    maxBytes: statedBytes ?? MAX_ENGINE_BYTES,
    immutable: isImmutablePath(basePath),
    onRetry: () => onState?.('retrying'),
    onProgress: (received) => onProgress?.(received, total),
    onDone: () => { onState?.('done'); finish(); },
    onFailed: (error) => { failure = error; finish(); },
  });
  total = unpackedSize(statedBytes, response);
  const compiled = Promise.resolve(compile(response));
  try {
    await Promise.race([downloaded, compiled]);
    return await withTimeout(compiled, WASM_FETCH_TIMEOUT_MS, 'WASM compile');
  } catch (error) {
    throw failure ?? error;
  }
}

/**
 * Load the engine, and start over when another build has taken its place meanwhile.
 * @param load Loads the manifest, the script and the engine, all three. Gets how often it started over.
 */
export async function withFreshStarts<T>(load: (freshStart: number) => Promise<T>, onState?: DownloadListener['onState']): Promise<T> {
  for (let freshStart = 0; ; freshStart += 1) {
    try {
      return await load(freshStart);
    } catch (error) {
      if (!(error instanceof DownloadChangedError) || freshStart >= FRESH_STARTS) throw error;
      onState?.('retrying');
    }
  }
}
