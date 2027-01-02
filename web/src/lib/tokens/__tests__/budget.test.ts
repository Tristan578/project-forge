import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

// ---------- Mocks ----------

const mockDeductTokens = vi.fn();
const mockGetTokenBalance = vi.fn();

vi.mock('@/lib/tokens/service', () => ({
  deductTokens: (...args: unknown[]) => mockDeductTokens(...args),
  getTokenBalance: (...args: unknown[]) => mockGetTokenBalance(...args),
}));

const mockNeonSqlResults: unknown[][] = [];
const mockNeonSql = vi.fn(
  (_strings: TemplateStringsArray, ..._values: unknown[]): Promise<unknown[]> => {
    const next = mockNeonSqlResults.shift();
    return Promise.resolve(next ?? []);
  },
);

const mockDbRows: unknown[][] = [];
const mockDbExecute = vi.fn((_query: SQL) => Promise.resolve({ rows: mockDbRows.shift() ?? [] }));
const mockDbLimit = vi.fn((_limit: number) => Promise.resolve(mockDbRows.shift() ?? []));
const mockDbWhere = vi.fn((_condition: SQL) => ({ limit: mockDbLimit }));
const mockDbFrom = vi.fn(() => ({ where: mockDbWhere }));
const mockDbSelect = vi.fn(() => ({ from: mockDbFrom }));
const dialect = new PgDialect();

vi.mock('@/lib/db/client', () => ({
  getDb: vi.fn(() => ({ execute: mockDbExecute, select: mockDbSelect })),
  getNeonSql: vi.fn(() => mockNeonSql),
  queryWithResilience: vi.fn((fn: () => Promise<unknown>) => fn()),
}));

// ---------- Helpers ----------

const MOCK_BALANCE = {
  monthlyRemaining: 500,
  monthlyTotal: 1000,
  addon: 200,
  total: 700,
  nextRefillDate: null,
};

function resetMocks() {
  vi.clearAllMocks();
  mockNeonSqlResults.length = 0;
  mockDbRows.length = 0;
  mockGetTokenBalance.mockResolvedValue(MOCK_BALANCE);
}

// ---------- Tests ----------

import {
  reserveTokenBudget,
  releaseUnusedBudget,
  recordStepUsage,
} from '../budget';

describe('reserveTokenBudget', () => {
  beforeEach(resetMocks);

  it('deducts tokens via deductTokens with pipeline_reserve operation', async () => {
    mockDeductTokens.mockResolvedValue({
      success: true,
      usageId: 'usage-123',
      remaining: MOCK_BALANCE,
    });

    const result = await reserveTokenBudget('user-1', 100);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.reservationId).toBe('usage-123');
      expect(result.remaining).toEqual(MOCK_BALANCE);
    }

    expect(mockDeductTokens).toHaveBeenCalledWith(
      'user-1',
      'pipeline_reserve',
      100,
      undefined,
      { type: 'pipeline_reservation', estimatedTotal: 100 },
    );
  });

  it('returns error when balance is insufficient', async () => {
    mockDeductTokens.mockResolvedValue({
      success: false,
      error: 'INSUFFICIENT_TOKENS',
      balance: { ...MOCK_BALANCE, total: 50 },
      cost: 100,
    });

    const result = await reserveTokenBudget('user-1', 100);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBe('INSUFFICIENT_TOKENS');
      expect(result.cost).toBe(100);
    }
  });

  it('returns free reservation for zero cost', async () => {
    const result = await reserveTokenBudget('user-1', 0);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.reservationId).toBe('free');
    }
    expect(mockDeductTokens).not.toHaveBeenCalled();
  });

  it('returns free reservation for negative cost', async () => {
    const result = await reserveTokenBudget('user-1', -10);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.reservationId).toBe('free');
    }
    expect(mockDeductTokens).not.toHaveBeenCalled();
  });
});

describe('releaseUnusedBudget', () => {
  beforeEach(resetMocks);

  it('refunds the difference between reserved and actual', async () => {
    // The real CTE calculates 200 - 120; synthetic PostgreSQL tests exercise
    // the actual balance/ledger and rollback rather than mocking that arithmetic.
    mockDbRows.push([{ refunded: 80 }]);

    const result = await releaseUnusedBudget('user-1', 'res-123', 120);

    expect(result.refunded).toBe(80);
    expect(mockDbExecute).toHaveBeenCalledTimes(1);
    expect(mockDbSelect).not.toHaveBeenCalled();
    expect(mockNeonSql).not.toHaveBeenCalled();
    const query = dialect.sqlToQuery(mockDbExecute.mock.calls[0][0]);
    expect(query.sql).toContain('WITH closed AS');
    expect(query.sql).toContain('ON CONFLICT');
    expect(query.sql).toContain('UPDATE users');
    expect(query.params).toEqual(expect.arrayContaining(['user-1', 'res-123', 120]));
  });

  it('does not refund when actual equals reserved', async () => {
    mockDbRows.push([{ refunded: 0 }], []);

    const result = await releaseUnusedBudget('user-1', 'res-123', 100);

    expect(result.refunded).toBe(0);
    expect(mockDbExecute).toHaveBeenCalledTimes(1);
    expect(mockDbSelect).toHaveBeenCalledTimes(1);
    expect(mockDbLimit).toHaveBeenCalledExactlyOnceWith(1);
    expect(dialect.sqlToQuery(mockDbExecute.mock.calls[0][0]).sql).toContain('GREATEST(tokens -');
    const receipt = dialect.sqlToQuery(mockDbWhere.mock.calls[0][0]);
    expect(receipt.sql).toContain(">'releaseId'");
    expect(receipt.params).toEqual(expect.arrayContaining(['user-1', 'res-123', 'partial_refund']));
    expect(mockNeonSql).not.toHaveBeenCalled();
  });

  it('does not refund when actual exceeds reserved', async () => {
    mockDbRows.push([{ refunded: 0 }], []);

    const result = await releaseUnusedBudget('user-1', 'res-123', 150);

    expect(result.refunded).toBe(0);
    expect(dialect.sqlToQuery(mockDbExecute.mock.calls[0][0]).params).toContain(150);
    expect(mockDbExecute).toHaveBeenCalledTimes(1);
    expect(mockDbSelect).toHaveBeenCalledTimes(1);
    expect(mockNeonSql).not.toHaveBeenCalled();
  });

  it('handles missing reservation record gracefully', async () => {
    // No rows returned
    mockDbRows.push([{ refunded: 0 }], []);

    const result = await releaseUnusedBudget('user-1', 'nonexistent', 50);

    expect(result.refunded).toBe(0);
    expect(mockDbExecute).toHaveBeenCalledTimes(1);
    expect(mockDbSelect).toHaveBeenCalledTimes(1);
    expect(mockNeonSql).not.toHaveBeenCalled();
  });

  it('is a no-op for free reservations', async () => {
    const result = await releaseUnusedBudget('user-1', 'free', 0);

    expect(result.refunded).toBe(0);
    expect(mockDbExecute).not.toHaveBeenCalled();
    expect(mockDbSelect).not.toHaveBeenCalled();
    expect(mockNeonSql).not.toHaveBeenCalled();
  });

  it('returns current balance after release', async () => {
    mockDbRows.push([{ refunded: 80 }]);
    const updatedBalance = { ...MOCK_BALANCE, total: 780 };
    mockGetTokenBalance.mockResolvedValue(updatedBalance);

    const result = await releaseUnusedBudget('user-1', 'res-123', 120);

    expect(result.remaining).toEqual(updatedBalance);
  });
});

describe('recordStepUsage', () => {
  beforeEach(resetMocks);

  it('inserts an audit row with step metadata', async () => {
    // First query: lookup userId + source from reservation
    mockNeonSqlResults.push([{ user_id: 'user-1', source: 'monthly' }]);
    // Second query: insert audit row (returns nothing)
    mockNeonSqlResults.push([]);

    await recordStepUsage('user-1', 'res-123', 'step-1', 25);

    // Two queries: lookup + insert
    expect(mockNeonSql).toHaveBeenCalledTimes(2);
  });

  it('propagates source from reservation to audit row', async () => {
    // Reservation was drawn from addon tokens
    mockNeonSqlResults.push([{ user_id: 'user-1', source: 'addon' }]);
    mockNeonSqlResults.push([]);

    await recordStepUsage('user-1', 'res-addon', 'step-2', 50);

    // The second call is the INSERT — verify the source parameter
    const insertCall = mockNeonSql.mock.calls[1];
    // Tagged template: insertCall[0] is TemplateStringsArray, rest are interpolated values
    // Interpolated values: userId, tokensUsed, source, metadata
    // ('pipeline_step' is a SQL literal, not interpolated)
    const interpolatedValues = insertCall.slice(1);
    expect(interpolatedValues[2]).toBe('addon');
  });

  it('propagates mixed source from reservation to audit row', async () => {
    mockNeonSqlResults.push([{ user_id: 'user-1', source: 'mixed' }]);
    mockNeonSqlResults.push([]);

    await recordStepUsage('user-1', 'res-mixed', 'step-3', 30);

    const insertCall = mockNeonSql.mock.calls[1];
    const interpolatedValues = insertCall.slice(1);
    expect(interpolatedValues[2]).toBe('mixed');
  });

  it('skips insert for zero tokens', async () => {
    await recordStepUsage('user-1', 'res-123', 'step-1', 0);

    expect(mockNeonSql).not.toHaveBeenCalled();
  });

  it('skips insert for negative tokens', async () => {
    await recordStepUsage('user-1', 'res-123', 'step-1', -5);

    expect(mockNeonSql).not.toHaveBeenCalled();
  });

  it('skips insert for free reservations', async () => {
    await recordStepUsage('user-1', 'free', 'step-1', 25);

    expect(mockNeonSql).not.toHaveBeenCalled();
  });

  it('handles missing reservation gracefully', async () => {
    mockNeonSqlResults.push([]);

    await recordStepUsage('user-1', 'nonexistent', 'step-1', 25);

    // Only lookup query, no insert
    expect(mockNeonSql).toHaveBeenCalledTimes(1);
  });

  it('rejects reservation owned by different user', async () => {
    // Reservation belongs to user-1 but caller claims user-2
    mockNeonSqlResults.push([]); // WHERE clause excludes mismatched userId

    await recordStepUsage('user-2', 'res-123', 'step-1', 25);

    // Only lookup query (returns 0 rows), no insert
    expect(mockNeonSql).toHaveBeenCalledTimes(1);
  });
});
