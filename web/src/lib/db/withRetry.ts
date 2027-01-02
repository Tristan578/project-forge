import 'server-only';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { NeonDbError } from '@neondatabase/serverless';

export interface RetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  multiplier?: number;
  jitterFactor?: number;
  /** Opt in ONLY for operations safe to replay after an ambiguous commit. */
  retryWrappedTransientErrors?: boolean;
}

type RetryTimingOptions = Required<Omit<RetryOptions, 'retryWrappedTransientErrors'>>;

const DEFAULT_OPTIONS: Required<RetryOptions> = {
  maxAttempts: 3,
  baseDelayMs: 100,
  maxDelayMs: 2000,
  multiplier: 2,
  jitterFactor: 0.25,
  retryWrappedTransientErrors: false,
};

/**
 * Classifies transient failures, not whether a particular operation is safe to replay.
 * Drizzle wraps query failures in an error containing SQL and bindings; only its
 * driver cause can establish transience, never that outer message.
 */
export function isTransientError(error: unknown): boolean {
  if (error instanceof DrizzleQueryError) return isTransientDrizzleCause(error);
  return isRawTransientError(error);
}

const MAX_CAUSE_DEPTH = 8;

function isTransientDrizzleCause(wrapped: DrizzleQueryError): boolean {
  const seen = new Set<Error>([wrapped]);
  let cause: unknown = wrapped.cause;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth++) {
    if (!(cause instanceof Error) || seen.has(cause)) return false;
    seen.add(cause);
    if (!(cause instanceof DrizzleQueryError)) {
      // A structured PostgreSQL state is more authoritative than text that
      // could quote a column, constraint, or submitted value. Only transport,
      // connection capacity, and server shutdown/unavailability states retry.
      const code = (cause as NodeJS.ErrnoException).code;
      if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) && /[0-9]/.test(code)) {
        return ['08000', '08001', '08003', '08006', '08007', '53300', '57P01', '57P02', '57P03'].includes(code);
      }
      // Neon HTTP records a failed fetch in sourceError; the driver's own
      // Error.cause is not populated for that path.
      if (cause instanceof NeonDbError && cause.sourceError !== undefined) {
        cause = cause.sourceError;
        continue;
      }
      if (cause.cause === undefined) {
        // Undici reports a peer closing its HTTP socket with this exact
        // transport code; its human-readable message need not name a socket.
        if (code === 'UND_ERR_SOCKET') return true;
        // The installed Neon HTTP driver uses this exact prefix for non-400
        // HTTP errors, without a SQLSTATE or separate status field. Inspect
        // only its fixed status prefix, never the arbitrary response body.
        if (cause instanceof NeonDbError) {
          const httpStatus = /^Server error \(HTTP status ([0-9]{3})\): /.exec(cause.message)?.[1];
          if (httpStatus !== undefined) return ['502', '503', '504'].includes(httpStatus);
        }
        if (/syntax error|authentication failed|permission denied|constraint|duplicate key|invalid input syntax|does not exist/i.test(cause.message)) return false;
        return isRawTransientError(cause) || (cause instanceof TypeError && cause.message === 'fetch failed');
      }
    }
    // Do not match intermediate wrapper text or follow non-error values.
    cause = cause.cause;
  }
  return false;
}

function isRawTransientError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;

  const message = error.message.toLowerCase();

  // Connection / network errors — retryable
  if (
    message.includes('connection refused') ||
    message.includes('econnrefused') ||
    message.includes('econnreset') ||
    message.includes('etimedout') ||
    message.includes('timeout') ||
    message.includes('network') ||
    message.includes('socket') ||
    message.includes('enotfound') ||
    message.includes('service unavailable') ||
    message.includes('too many connections') ||
    message.includes('connection terminated') ||
    message.includes('connection closed') ||
    message.includes('server closed the connection') ||
    message.includes('failed to fetch')
  ) {
    return true;
  }

  // Node errno-style socket error codes (ECONNREFUSED, ECONNRESET, ETIMEDOUT)
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'ETIMEDOUT') {
    return true;
  }

  return false;
}

/**
 * Compute delay for attempt N (0-indexed) with exponential backoff and jitter.
 * Delay = min(baseDelayMs * multiplier^attempt, maxDelayMs) * jitter
 */
export function computeDelay(attempt: number, options: RetryTimingOptions): number {
  const exponential = options.baseDelayMs * Math.pow(options.multiplier, attempt);
  const capped = Math.min(exponential, options.maxDelayMs);
  // Apply ±jitterFactor jitter: multiply by [1 - jitterFactor, 1 + jitterFactor]
  const jitter = 1 + options.jitterFactor * (Math.random() * 2 - 1);
  return Math.round(capped * jitter);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Wraps an async operation with exponential backoff retry logic.
 * Only retries on transient errors (connection failures, timeouts, network issues).
 * Wrapped Drizzle failures additionally require explicit replay-safe opt-in.
 * Auth errors, syntax errors, and constraint violations are thrown immediately.
 */
export async function withRetry<T>(
  operation: () => Promise<T>,
  options: RetryOptions = {}
): Promise<T> {
  const opts: Required<RetryOptions> = { ...DEFAULT_OPTIONS, ...options };
  // Guard against 0 or negative maxAttempts which would skip the loop
  // entirely and throw undefined.
  opts.maxAttempts = Math.max(1, opts.maxAttempts);
  // Clamp jitterFactor to [0, 1] — values > 1 could produce negative delays.
  opts.jitterFactor = Math.max(0, Math.min(1, opts.jitterFactor));
  let lastError: unknown;

  for (let attempt = 0; attempt < opts.maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;

      // A transient driver failure can happen after a committed write. Do not
      // expand automatic replay for existing callers merely because we now
      // understand Drizzle's wrapped cause. Raw-error behavior stays unchanged.
      if ((error instanceof DrizzleQueryError && !opts.retryWrappedTransientErrors) || !isTransientError(error)) {
        throw error;
      }

      // Don't sleep after the last attempt
      if (attempt < opts.maxAttempts - 1) {
        const delay = computeDelay(attempt, opts);
        await sleep(delay);
      }
    }
  }

  throw lastError;
}
