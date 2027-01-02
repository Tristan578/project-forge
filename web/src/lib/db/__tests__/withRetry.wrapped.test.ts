// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { NeonDbError } from '@neondatabase/serverless';
import { sql } from 'drizzle-orm';
import type { TestHarness } from './pgliteHarness';

vi.mock('server-only', () => ({}));
import { isTransientError, withRetry } from '../withRetry';
import { createTestHarness } from './pgliteHarness';

const transport = () => Object.assign(new Error('connection reset by peer'), { code: 'ECONNRESET' });
const wrapped = (cause?: Error, query = 'SELECT 1', params: unknown[] = []) => new DrizzleQueryError(query, params, cause);
const replaySafe = { retryWrappedTransientErrors: true, maxAttempts: 3, baseDelayMs: 0, jitterFactor: 0 };

describe('actual wrapped Drizzle error classification', () => {
  it('recognizes the transient driver cause, including a nested cause', () => {
    expect(isTransientError(wrapped(transport()))).toBe(true);
    expect(isTransientError(wrapped(new Error('driver failed', { cause: transport() })))).toBe(true);
  });

  it('recognizes the actual Neon HTTP failed-fetch sourceError, without reading query text', () => {
    const driver = new NeonDbError('Error connecting to database: TypeError: fetch failed');
    driver.sourceError = new TypeError('fetch failed', { cause: transport() });
    expect(isTransientError(wrapped(driver))).toBe(true);
    const codeOnly = Object.assign(new NeonDbError('connection failed'), { code: '08006' });
    expect(isTransientError(wrapped(codeOnly))).toBe(true);
  });

  it.each(['42601', '28P01', '23505', '08P01'])('does not classify SQL or bindings as transport, including SQLSTATE %s', code => {
    const error = Object.assign(new Error('SQL failure mentioning network timeout'), { code });
    expect(isTransientError(wrapped(error, 'SELECT network_timeout FROM x', ['ECONNRESET']))).toBe(false);
    expect(isTransientError(wrapped(undefined, 'SELECT network_timeout FROM x', ['ECONNRESET']))).toBe(false);
    expect(isTransientError(wrapped(new Error('duplicate key violates unique constraint network_timeout')))).toBe(false);
  });

  it('rejects cyclic and overlong causes, without trusting intermediate text', () => {
    const cyclic = new Error('network timeout');
    cyclic.cause = cyclic;
    expect(isTransientError(wrapped(cyclic))).toBe(false);
    let nested: Error = transport();
    for (let i = 0; i < 20; i++) nested = new Error('network timeout', { cause: nested });
    expect(isTransientError(wrapped(nested))).toBe(false);
  });

  it('does not replay a wrapped transient operation by default, even if SQL text matches raw retry words', async () => {
    const error = wrapped(transport(), 'UPDATE network_timeout SET n = n + 1');
    const operation = vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce('replayed');
    await expect(withRetry(operation, { maxAttempts: 3, baseDelayMs: 0 })).rejects.toBe(error);
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it('replays only explicitly opted-in wrapped transient failures and stops at the attempt limit', async () => {
    const error = wrapped(transport());
    const operation = vi.fn().mockRejectedValue(error);
    await expect(withRetry(operation, replaySafe)).rejects.toBe(error);
    expect(operation).toHaveBeenCalledTimes(3);
  });

  it('does not retry a nontransient SQL failure even when opted in', async () => {
    const error = wrapped(Object.assign(new Error('syntax error near network'), { code: '42601' }), 'SELECT network');
    const operation = vi.fn().mockRejectedValue(error);
    await expect(withRetry(operation, replaySafe)).rejects.toBe(error);
    expect(operation).toHaveBeenCalledTimes(1);
  });
});

describe('real disposable PostgreSQL replay-safe write', () => {
  let harness: TestHarness;
  beforeAll(async () => {
    harness = await createTestHarness();
    await harness.neonSql`CREATE TABLE retry_probe (id text PRIMARY KEY, receipt integer NOT NULL)`;
  });
  afterAll(async () => { await harness?.close(); });
  beforeEach(async () => { await harness.neonSql`DELETE FROM retry_probe`; });

  it.each(['before', 'after'] as const)('recovers a receipt after a wrapped transport failure %s the committed write, with one row', async fault => {
    let attempts = 0;
    const receipt = await withRetry(async () => {
      const first = ++attempts === 1;
      if (first && fault === 'before') throw wrapped(transport());
      const result = await harness.db.execute<{ receipt: number }>(sql`
        INSERT INTO retry_probe (id, receipt) VALUES ('stable-id', 7)
        ON CONFLICT (id) DO NOTHING RETURNING receipt
      `);
      if (first && fault === 'after') throw wrapped(transport());
      if (result.rows.length) return result.rows[0]!.receipt;
      const prior = await harness.db.execute<{ receipt: number }>(sql`SELECT receipt FROM retry_probe WHERE id = 'stable-id'`);
      return prior.rows[0]!.receipt;
    }, replaySafe);
    expect(receipt).toBe(7);
    expect(attempts).toBe(2);
    expect(await harness.neonSql`SELECT id, receipt FROM retry_probe`).toEqual([{ id: 'stable-id', receipt: 7 }]);
  });
});
