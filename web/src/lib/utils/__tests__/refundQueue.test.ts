import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { FailedRefund } from '../refundQueue';

import {
  enqueueFailedRefund,
  getFailedRefunds,
  removeFailedRefund,
  processFailedRefunds,
} from '../refundQueue';

const localStorageStore: Record<string, string> = {};

const mockLocalStorage = {
  getItem: vi.fn((key: string) => localStorageStore[key] ?? null),
  setItem: vi.fn((key: string, value: string) => {
    localStorageStore[key] = value;
  }),
  removeItem: vi.fn((key: string) => {
    delete localStorageStore[key];
  }),
  clear: vi.fn(() => {
    for (const k of Object.keys(localStorageStore)) delete localStorageStore[k];
  }),
  get length() {
    return Object.keys(localStorageStore).length;
  },
  key: vi.fn((index: number) => Object.keys(localStorageStore)[index] ?? null),
};

const mockFetch = vi.fn();

const STORAGE_KEY = 'forge-failed-refunds';

function makeRefund(jobId: string, overrides?: Partial<FailedRefund>): FailedRefund {
  return { jobId, provider: 'meshy', amount: 100, timestamp: 1000, ...overrides };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', mockLocalStorage);
  vi.stubGlobal('fetch', mockFetch);
  mockLocalStorage.clear();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('enqueueFailedRefund', () => {
  it('preserves the provider-status refund guard through a persisted retry', async () => {
    enqueueFailedRefund(makeRefund('provider-1', { providerFailure: true, generationJobId: 'row-1' }));
    mockFetch.mockResolvedValueOnce({ ok: false, status: 409 });
    await processFailedRefunds();
    expect(mockFetch.mock.calls[0][1].method).toBe('PUT');
    expect(JSON.parse(String(mockFetch.mock.calls[0][1].body))).toEqual({ usageId: 'provider-1', providerFailure: true, generationJobId: 'row-1' });
    expect(getFailedRefunds()).toEqual([]);
  });

  it('does not fall back to legacy refund on a server without the guarded method', async () => {
    const entry = makeRefund('provider-1', { providerFailure: true, generationJobId: 'row-1' });
    enqueueFailedRefund(entry);
    mockFetch.mockResolvedValueOnce({ ok: false, status: 405 });
    await processFailedRefunds();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][1].method).toBe('PUT');
    expect(getFailedRefunds()).toEqual([entry]);
  });

  it('requires an explicit claim receipt before removing a guarded retry', async () => {
    const entry = makeRefund('provider-1', { providerFailure: true, generationJobId: 'row-1' });
    enqueueFailedRefund(entry);
    vi.useFakeTimers();
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
    const unconfirmed = processFailedRefunds();
    await vi.runAllTimersAsync();
    await unconfirmed;
    expect(getFailedRefunds()).toEqual([entry]);
    expect(mockFetch.mock.calls.every(call => call[1].method === 'PUT')).toBe(true);
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ claimed: true, status: 'failed', refunded: false }) });
    await processFailedRefunds();
    expect(getFailedRefunds()).toEqual([]);
  });

  it('adds an entry to an empty queue', () => {
    enqueueFailedRefund(makeRefund('job-1'));
    const queue = getFailedRefunds();
    expect(queue).toHaveLength(1);
    expect(queue[0].jobId).toBe('job-1');
  });

  it('appends to an existing queue', () => {
    enqueueFailedRefund(makeRefund('job-1'));
    enqueueFailedRefund(makeRefund('job-2'));
    const queue = getFailedRefunds();
    expect(queue).toHaveLength(2);
    expect(queue[1].jobId).toBe('job-2');
  });

  it('evicts the oldest entry (FIFO) when max capacity (50) is reached', () => {
    // Fill the queue to exactly 50
    for (let i = 0; i < 50; i++) {
      enqueueFailedRefund(makeRefund(`job-${i}`));
    }

    // Adding one more should evict job-0
    enqueueFailedRefund(makeRefund('job-overflow'));

    const queue = getFailedRefunds();
    expect(queue).toHaveLength(50);
    expect(queue.find((r) => r.jobId === 'job-0')).toBeUndefined();
    expect(queue[queue.length - 1].jobId).toBe('job-overflow');
  });

  it('handles corrupted localStorage gracefully', () => {
    localStorageStore[STORAGE_KEY] = 'not-valid-json{{';
    expect(() => enqueueFailedRefund(makeRefund('job-1'))).not.toThrow();
    const queue = getFailedRefunds();
    // Corrupted data is treated as empty; the new entry is the only one
    expect(queue).toHaveLength(1);
  });
});

describe('getFailedRefunds', () => {
  it('returns an empty array when nothing is queued', () => {
    expect(getFailedRefunds()).toEqual([]);
  });

  it('returns all queued entries without removing them', () => {
    enqueueFailedRefund(makeRefund('job-1'));
    enqueueFailedRefund(makeRefund('job-2'));
    expect(getFailedRefunds()).toHaveLength(2);
    // Calling again still returns them
    expect(getFailedRefunds()).toHaveLength(2);
  });
});

describe('removeFailedRefund', () => {
  it('removes the matching entry by jobId', () => {
    enqueueFailedRefund(makeRefund('job-1'));
    enqueueFailedRefund(makeRefund('job-2'));
    removeFailedRefund('job-1');
    const queue = getFailedRefunds();
    expect(queue).toHaveLength(1);
    expect(queue[0].jobId).toBe('job-2');
  });

  it('does nothing if the jobId is not in the queue', () => {
    enqueueFailedRefund(makeRefund('job-1'));
    removeFailedRefund('nonexistent');
    expect(getFailedRefunds()).toHaveLength(1);
  });
});

describe('processFailedRefunds', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('does nothing when the queue is empty', async () => {
    await processFailedRefunds();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('calls the refund API for each queued entry', async () => {
    enqueueFailedRefund(makeRefund('job-1'));
    enqueueFailedRefund(makeRefund('job-2'));

    mockFetch.mockResolvedValue({ ok: true });

    const promise = processFailedRefunds();
    await vi.runAllTimersAsync();
    await promise;

    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('removes entries from the queue on successful refund', async () => {
    enqueueFailedRefund(makeRefund('job-1'));
    enqueueFailedRefund(makeRefund('job-2'));

    mockFetch.mockResolvedValue({ ok: true });

    const promise = processFailedRefunds();
    await vi.runAllTimersAsync();
    await promise;

    expect(getFailedRefunds()).toHaveLength(0);
  });

  it('removes an entry that the server refuses because the generation finished', async () => {
    enqueueFailedRefund(makeRefund('job-1'));
    mockFetch.mockResolvedValue({ ok: false, status: 409 });

    await processFailedRefunds();

    expect(getFailedRefunds()).toEqual([]);
  });

  it('keeps failed entries in the queue when the API call fails', async () => {
    enqueueFailedRefund(makeRefund('job-1'));
    enqueueFailedRefund(makeRefund('job-2'));

    mockFetch.mockRejectedValue(new Error('Network error'));

    const promise = processFailedRefunds();
    await vi.runAllTimersAsync();
    await promise;

    // Both entries should still be in the queue
    expect(getFailedRefunds()).toHaveLength(2);
  });

  it('removes successful entries and keeps failed ones', async () => {
    enqueueFailedRefund(makeRefund('job-1'));
    enqueueFailedRefund(makeRefund('job-2'));

    mockFetch
      .mockResolvedValueOnce({ ok: true })    // job-1 succeeds
      .mockRejectedValue(new Error('fail'));   // job-2 fails

    const promise = processFailedRefunds();
    await vi.runAllTimersAsync();
    await promise;

    const queue = getFailedRefunds();
    expect(queue).toHaveLength(1);
    expect(queue[0].jobId).toBe('job-2');
  });
});
