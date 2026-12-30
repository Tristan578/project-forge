/** @vitest-environment node */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class SlowWorker {
  static made: SlowWorker[] = [];
  onmessage: (() => void) | null = null;
  onerror: (() => void) | null = null;
  postMessage = vi.fn();
  terminate = vi.fn();
  constructor() { SlowWorker.made.push(this); }
}

describe('loadScriptWorker', () => {
  let load: () => Promise<void> | null;
  beforeEach(async () => {
    SlowWorker.made = [];
    vi.stubGlobal('Worker', SlowWorker);
    vi.resetModules();
    load = (await import('../scriptWorkerLoader')).loadScriptWorker;
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('loads the code once, leaves no worker behind, and then has nothing to wait for', async () => {
    const [first, second] = [load(), load()];
    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(SlowWorker.made).toHaveLength(1);
    const [probe] = SlowWorker.made;
    expect(probe.postMessage).toHaveBeenCalledWith({ type: 'init', scripts: [] });
    probe.onmessage?.();
    await first;
    expect(probe.terminate).toHaveBeenCalledTimes(1);
    expect(load()).toBeNull();
  });

  it('starts a new download instead of waiting for one that hangs', async () => {
    vi.useFakeTimers();
    const dead = load();
    dead?.catch(() => {});
    vi.advanceTimersByTime(29_000);
    expect(load()).toBe(dead);
    vi.advanceTimersByTime(1000);
    const fresh = load();
    expect(SlowWorker.made).toHaveLength(2);
    await expect(dead).rejects.toThrow('did not load');
    expect(SlowWorker.made[0].terminate).toHaveBeenCalled();
    // The end of the old one does not end the new one.
    expect(load()).toBe(fresh);
    SlowWorker.made[1].onmessage?.();
    await fresh;
    expect(load()).toBeNull();
    vi.useRealTimers();
  });

  it('tries again after a load that failed', async () => {
    const failed = load();
    SlowWorker.made[0].onerror?.();
    await expect(failed).rejects.toThrow('did not load');
    expect(load()).not.toBeNull();
    expect(SlowWorker.made).toHaveLength(2);
  });
});
