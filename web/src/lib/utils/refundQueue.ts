/**
 * localStorage-backed queue for failed token refunds.
 *
 * When retryWithBackoff exhausts all attempts for a refund API call, the
 * refund is persisted here so it can be retried in the next browser session.
 *
 * Storage key: forge-failed-refunds
 * Max queue size: 50 entries (FIFO eviction — oldest entries dropped first)
 */

import { retryWithBackoff } from './retryWithBackoff';

export interface FailedRefund {
  jobId: string;
  provider: string;
  amount: number;
  timestamp: number;
  /** Keep the saved-completion guard when retrying a provider-status failure. */
  providerFailure?: boolean;
  generationJobId?: string | undefined;
}

const STORAGE_KEY = 'forge-failed-refunds';
const MAX_QUEUE_SIZE = 50;

function isValidRefund(item: unknown): item is FailedRefund {
  if (typeof item !== 'object' || item === null) return false;
  const obj = item as Record<string, unknown>;
  return (
    typeof obj.jobId === 'string' &&
    typeof obj.provider === 'string' &&
    typeof obj.amount === 'number' &&
    typeof obj.timestamp === 'number' &&
    (obj.providerFailure === undefined || typeof obj.providerFailure === 'boolean') &&
    (obj.providerFailure !== true || typeof obj.generationJobId === 'string')
  );
}

function readQueue(): FailedRefund[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidRefund);
  } catch {
    return [];
  }
}

function writeQueue(entries: FailedRefund[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // localStorage may be unavailable (e.g. private browsing quota exceeded)
  }
}

/** Add a failed refund to the persistent queue. Deduplicates by jobId.
 *  Evicts the oldest entry when the queue would exceed MAX_QUEUE_SIZE (FIFO). */
export function enqueueFailedRefund(refund: FailedRefund): void {
  const queue = readQueue().filter((r) => r.jobId !== refund.jobId);
  queue.push(refund);
  // Evict oldest entries if we exceed the cap
  const trimmed = queue.length > MAX_QUEUE_SIZE ? queue.slice(queue.length - MAX_QUEUE_SIZE) : queue;
  writeQueue(trimmed);
}

/** Return all queued failed refunds without removing them. */
export function getFailedRefunds(): FailedRefund[] {
  return readQueue();
}

/** Remove a single queued refund by jobId (called after a successful retry). */
export function removeFailedRefund(jobId: string): void {
  const queue = readQueue().filter((r) => r.jobId !== jobId);
  writeQueue(queue);
}

/** Attempt to process all queued refunds.
 *
 *  For each entry:
 *  - Calls legacy POST with { usageId: jobId } or guarded PUT with the exact
 *    saved row and usage ID; a guarded entry never falls back to legacy POST.
 *  - On success, or 409 (the job did finish, nothing is due): removes from the queue
 *  - On failure: leaves the entry in the queue for the next session
 */
export async function processFailedRefunds(): Promise<void> {
  const queue = readQueue();
  if (queue.length === 0) return;

  // Process sequentially to avoid concurrent localStorage read-modify-write races
  for (const refund of queue) {
    try {
      await retryWithBackoff(
        () =>
          fetch('/api/generate/refund', {
            method: refund.providerFailure === true ? 'PUT' : 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ usageId: refund.jobId, ...(refund.providerFailure === true && { providerFailure: true, generationJobId: refund.generationJobId }) }),
          }).then(async (res) => {
            if (!res.ok && res.status !== 409) {
              const err = new Error(`Refund failed: ${res.status}`);
              // Attach status for isRetryable filter
              (err as Error & { status: number }).status = res.status;
              throw err;
            }
            if (refund.providerFailure === true && res.ok) {
              const receipt = await res.json() as { claimed?: boolean; status?: string; refunded?: boolean };
              if (receipt.claimed !== true || (receipt.status !== 'failed' && receipt.status !== 'cancelled') || typeof receipt.refunded !== 'boolean') {
                throw new Error('Saved failure claim receipt missing');
              }
            }
          }),
        {
          maxAttempts: 2,
          baseDelayMs: 300,
          // Only retry on 5xx server errors and network failures.
          // 4xx (auth, rate-limit, bad request) are not retryable.
          isRetryable: (err) => {
            const status = (err as Error & { status?: number }).status;
            return status === undefined || status >= 500;
          },
        },
      );
      removeFailedRefund(refund.jobId);
    } catch {
      // Leave in queue for next session
    }
  }
}
