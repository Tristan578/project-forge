import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { DOWNLOAD_STALL_TIMEOUT_MS } from '@/lib/config/timeouts';
import { DOWNLOAD_FAILED_MESSAGE, DownloadChangedError, DownloadFailedError, downloadSteadily } from '../steadyDownload';

const URL_ = 'https://cdn.example.com/engine.wasm';
const FILE = Uint8Array.from({ length: 40 }, (_, index) => index);

/** What the server does next: send some bytes, wait, break off, or fall silent. */
type Step = { send: number } | { wait: number } | 'break' | 'silence';

/** An answer that sends `FILE` from its start, step by step, and ends unless told otherwise. */
function answer(steps: Step[], init: ResponseInit = { headers: { etag: '"a"' } }): Response {
  let sent = 0;
  const queue = [...steps];
  return new Response(new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        const step = queue.shift();
        if (step === undefined) return controller.close();
        if (step === 'break') return controller.error(new TypeError('network error'));
        if (step === 'silence') return new Promise<void>(() => undefined);
        if ('wait' in step) {
          // eslint-disable-next-line no-restricted-syntax -- the clock is fake; the server is the one that waits
          await new Promise((resolve) => setTimeout(resolve, step.wait));
          continue;
        }
        controller.enqueue(FILE.slice(sent, sent + step.send));
        sent += step.send;
        return;
      }
    },
  }, { highWaterMark: 0 }), init);
}

const whole: Step[] = [{ send: 25 }, { send: 15 }];
const status = (code: number) => new Response(null, { status: code, statusText: 'Refused' });

describe('downloadSteadily (#10688)', () => {
  let fetchSpy: MockInstance<typeof fetch>;
  beforeEach(() => {
    vi.useFakeTimers();
    fetchSpy = vi.spyOn(globalThis, 'fetch');
  });
  afterEach(() => { vi.useRealTimers(); });

  /** Download to the end while the clock runs, and give the bytes or the error. */
  async function run(options: Parameters<typeof downloadSteadily>[1] = {}): Promise<Uint8Array | Error> {
    let outcome: Uint8Array | Error | undefined;
    downloadSteadily(URL_, options)
      .then(async (response) => new Uint8Array(await response.arrayBuffer()))
      .then((bytes) => { outcome = bytes; }, (error: Error) => { outcome = error; });
    for (let second = 0; outcome === undefined && second < 3600; second += 1) await vi.advanceTimersByTimeAsync(1000);
    if (outcome === undefined) throw new Error('no outcome within an hour');
    return outcome;
  }

  it('goes on for as long as bytes arrive, far beyond the limit for standing still', async () => {
    const slow = Array.from({ length: 40 }, (): Step[] => [{ wait: DOWNLOAD_STALL_TIMEOUT_MS - 1000 }, { send: 1 }]).flat();
    fetchSpy.mockResolvedValueOnce(answer(slow));
    const progress: number[] = [];
    const onDone = vi.fn();
    expect(await run({ onProgress: (bytes) => progress.push(bytes), onDone })).toEqual(FILE);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(progress).toEqual(Array.from({ length: 40 }, (_, index) => index + 1));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it.each<[string, Step]>([['stands still', 'silence'], ['breaks off', 'break']])(
    'starts again when a download %s, and the reader gets every byte once',
    async (_name, trouble) => {
      fetchSpy.mockResolvedValueOnce(answer([{ send: 10 }, { send: 10 }, trouble])).mockResolvedValueOnce(answer(whole));
      const progress: number[] = [];
      expect(await run({ onProgress: (bytes) => progress.push(bytes) })).toEqual(FILE);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(progress).toEqual([10, 20, 0, 25, 40]);
    },
  );

  it('ends the request that stood still', async () => {
    fetchSpy.mockResolvedValueOnce(answer([{ send: 10 }, 'silence'])).mockResolvedValueOnce(answer(whole));
    await run();
    expect(fetchSpy.mock.calls.map(([, init]) => init?.signal?.aborted)).toEqual([true, false]);
  });

  it('tries again when no answer comes at all', async () => {
    fetchSpy.mockReturnValueOnce(new Promise(() => undefined)).mockResolvedValueOnce(answer(whole));
    expect(await run()).toEqual(FILE);
  });

  it('gives up after three attempts, in plain words, and tells who reads the body', async () => {
    fetchSpy.mockImplementation(async () => answer([{ send: 10 }, 'silence']));
    const onFailed = vi.fn();
    const error = await run({ onFailed });
    expect(error).toBeInstanceOf(DownloadFailedError);
    expect((error as Error).message).toBe(DOWNLOAD_FAILED_MESSAGE);
    expect(onFailed).toHaveBeenCalledWith(error);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('refuses a second answer that is shorter than what was already read', async () => {
    fetchSpy.mockResolvedValueOnce(answer([{ send: 20 }, 'break'])).mockImplementation(async () => answer([{ send: 5 }]));
    expect(await run()).toBeInstanceOf(DownloadFailedError);
  });

  // An address without a version, such as `/latest/`, gives another file after a deployment.
  it.each<[string, Record<string, string>, Record<string, string>, boolean]>([
    ['the same ETag', { etag: '"a"' }, { etag: 'W/"a"' }, true],
    ['another ETag', { etag: '"a"', 'last-modified': 'Mon' }, { etag: '"b"', 'last-modified': 'Mon' }, false],
    ['the same date where the ETag is hidden', { 'last-modified': 'Mon' }, { 'last-modified': 'Mon' }, true],
    ['another date', { 'last-modified': 'Mon' }, { 'last-modified': 'Tue' }, false],
    ['nothing to compare', {}, {}, false],
  ])('joins two answers only when they are provably one file: %s', async (_name, before, after, joined) => {
    fetchSpy
      .mockResolvedValueOnce(answer([{ send: 10 }, 'break'], { headers: before }))
      .mockResolvedValueOnce(answer(whole, { headers: after }));
    const outcome = await run();
    if (joined) expect(outcome).toEqual(FILE);
    else expect(outcome).toBeInstanceOf(DownloadChangedError);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('joins without anything to compare when the address names a version', async () => {
    fetchSpy
      .mockResolvedValueOnce(answer([{ send: 10 }, 'break'], { headers: {} }))
      .mockResolvedValueOnce(answer(whole, { headers: {} }));
    expect(await run({ immutable: true })).toEqual(FILE);
  });

  it('takes any file when nothing of the first was read yet', async () => {
    fetchSpy
      .mockResolvedValueOnce(answer(['break'], { headers: { etag: '"a"' } }))
      .mockResolvedValueOnce(answer(whole, { headers: { etag: '"b"' } }));
    expect(await run()).toEqual(FILE);
  });

  it('ends a file that is larger than it may be, and takes one of exactly that size', async () => {
    fetchSpy.mockImplementation(async () => answer(whole));
    expect(await run({ maxBytes: 40 })).toEqual(FILE);
    fetchSpy.mockClear();
    expect(await run({ maxBytes: 39 })).toBeInstanceOf(DownloadChangedError);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  it('says that it starts again before each new attempt', async () => {
    fetchSpy.mockResolvedValueOnce(answer([{ send: 10 }, 'break'])).mockResolvedValueOnce(status(502)).mockResolvedValueOnce(answer(whole));
    const onRetry = vi.fn();
    expect(await run({ onRetry })).toEqual(FILE);
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it('does not try again after a 404', async () => {
    fetchSpy.mockResolvedValueOnce(status(404));
    expect((await run() as Error).message).toBe('WASM fetch failed: 404 Refused');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('tries again after a 502, and names the status when it stays', async () => {
    fetchSpy.mockResolvedValueOnce(status(502)).mockResolvedValueOnce(answer(whole));
    expect(await run()).toEqual(FILE);
    fetchSpy.mockImplementation(async () => status(503));
    expect((await run() as Error).message).toBe('WASM fetch failed: 503 Refused');
  });

  it('stops at once when the caller gives up, before and during the download', async () => {
    const before = new AbortController();
    before.abort();
    expect((await run({ signal: before.signal }) as Error).name).toBe('AbortError');
    expect(fetchSpy).not.toHaveBeenCalled();

    const during = new AbortController();
    fetchSpy.mockImplementation(async () => answer([{ send: 10 }, 'silence']));
    await run({ signal: during.signal, onProgress: () => during.abort() });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
