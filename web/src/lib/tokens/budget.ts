/**
 * Token budget reservation for game creation pipelines.
 *
 * Wraps the existing token service with pipeline-specific operations:
 * - reserveTokenBudget(): deducts the high-variance estimate upfront
 * - releaseUnusedBudget(): refunds the difference (reserved - actual)
 * - recordStepUsage(): inserts audit rows per-step (no additional deduction)
 *
 * No new DB tables — uses existing token_usage table with metadata.
 *
 * Spec: specs/2026-04-12-e1-pipeline-integration.md (Deliverable 3)
 */

import { and, eq, sql } from 'drizzle-orm';
import { tokenUsage } from '../db/schema';
import { deductTokens, getTokenBalance } from './service';
import type { TokenBalance } from './service';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface BudgetReservation {
  reservationId: string;
  userId: string;
  estimatedTotal: number;
  actualUsed: number;
  status: 'active' | 'released' | 'expired';
  createdAt: string;
}

export interface ReserveSuccess {
  success: true;
  reservationId: string;
  remaining: TokenBalance;
}

export interface ReserveError {
  success: false;
  error: 'INSUFFICIENT_TOKENS';
  balance: TokenBalance;
  cost: number;
}

// ---------------------------------------------------------------------------
// Reserve
// ---------------------------------------------------------------------------

/**
 * Reserve tokens upfront for a pipeline run.
 *
 * Deducts the full estimated cost atomically using the existing
 * deductTokens() with operation 'pipeline_reserve'. The reservation ID
 * is the usage record ID — used later to release unused tokens.
 */
export async function reserveTokenBudget(
  userId: string,
  estimatedTotal: number,
): Promise<ReserveSuccess | ReserveError> {
  if (estimatedTotal <= 0) {
    const balance = await getTokenBalance(userId);
    return {
      success: true,
      reservationId: 'free',
      remaining: balance,
    };
  }

  const result = await deductTokens(
    userId,
    'pipeline_reserve',
    estimatedTotal,
    undefined,
    { type: 'pipeline_reservation', estimatedTotal },
  );

  if (!result.success) {
    return {
      success: false,
      error: 'INSUFFICIENT_TOKENS',
      balance: result.balance,
      cost: estimatedTotal,
    };
  }

  return {
    success: true,
    reservationId: result.usageId,
    remaining: result.remaining,
  };
}

// ---------------------------------------------------------------------------
// Release
// ---------------------------------------------------------------------------

/**
 * Release unused tokens after pipeline completes or cancels.
 *
 * Calculates (reserved - actualUsed) and refunds the difference.
 * Close, insert the idempotent partial-refund row and credit the correct pools
 * in one statement. A later release cannot choose a different actualUsed, even
 * when the first release did not need a refund. A per-invocation identifier
 * recovers a committed credit if the database response was lost.
 */
export async function releaseUnusedBudget(
  userId: string,
  reservationId: string,
  actualUsed: number,
): Promise<{ refunded: number; remaining: TokenBalance }> {
  if (reservationId === 'free') {
    const remaining = await getTokenBalance(userId);
    return { refunded: 0, remaining };
  }

  const { getDb, queryWithResilience } = await import('../db/client');
  const releaseId = crypto.randomUUID();
  const used = Math.max(0, actualUsed);

  // The guarded row UPDATE serializes competing releases and establishes the
  // compatibility contract for any later reservation-debit feature.
  const result = await queryWithResilience(() =>
    getDb().execute<{ refunded: number }>(sql`
      WITH closed AS (
        UPDATE token_usage
        SET metadata = COALESCE(metadata, '{}'::jsonb) ||
          jsonb_build_object('released', true, 'releaseId', ${releaseId}::text)
        WHERE id = ${reservationId}::uuid
          AND user_id = ${userId}::uuid
          AND operation = 'pipeline_reserve'
          AND NOT COALESCE(metadata, '{}'::jsonb) ? 'released'
        RETURNING id AS reservation_id, tokens, source, metadata
      ), raw_amounts AS (
        SELECT reservation_id, source, GREATEST(tokens - ${used}::integer, 0) AS amount,
          CASE WHEN source = 'monthly' THEN GREATEST(tokens - ${used}::integer, 0)::double precision
            WHEN source = 'mixed' AND tokens > 0 AND metadata ? '_split' THEN
              (metadata #>> '{_split,monthly}')::double precision *
                (GREATEST(tokens - ${used}::integer, 0)::double precision / tokens::double precision)
            ELSE 0::double precision END AS monthly_raw
        FROM closed
      ), amounts AS (
        -- Match legacy Math.round(monthly * (amount / tokens)) precisely:
        -- ratio first in floating point, then nearest integer with half up.
        -- ROUND(float8) ties-to-even, and floor(x+0.5) can round a value
        -- immediately below a half boundary up during addition.
        SELECT reservation_id, source, amount,
          (FLOOR(monthly_raw) + CASE WHEN monthly_raw - FLOOR(monthly_raw) >= 0.5
            THEN 1 ELSE 0 END)::integer AS monthly
        FROM raw_amounts
      ), ins AS (
        INSERT INTO token_usage (user_id, operation, tokens, source, metadata)
        SELECT ${userId}::uuid, 'partial_refund', -amount, source,
          jsonb_build_object('reason', 'pipeline_unused_budget',
            'refundedUsageId', reservation_id::text, 'releaseId', ${releaseId}::text)
        FROM amounts WHERE amount > 0
          -- UUID equality is insensitive to letter case, but historical refund
          -- keys are text. Reconcile already committed legacy keys in either
          -- valid spelling and always write the locked row's canonical ID.
          AND NOT EXISTS (SELECT 1 FROM token_usage AS prior
            WHERE prior.user_id = ${userId}::uuid AND prior.operation = 'partial_refund'
              AND lower(prior.metadata->>'refundedUsageId') = amounts.reservation_id::text)
        ON CONFLICT (user_id, operation, (metadata->>'refundedUsageId'))
          WHERE operation IN ('refund','partial_refund') DO NOTHING
        RETURNING id
      ), credited AS (
        UPDATE users SET monthly_tokens_used = GREATEST(0, monthly_tokens_used - amounts.monthly),
          addon_tokens = addon_tokens + amounts.amount - amounts.monthly, updated_at = NOW()
        FROM amounts WHERE users.id = ${userId}::uuid AND EXISTS (SELECT 1 FROM ins)
        RETURNING amounts.amount
      )
      SELECT COALESCE((SELECT amount FROM credited), 0) AS refunded
    `),
    // Guarded closure and durable invocation receipt make ambiguous commit replay safe.
    { retryWrappedTransientErrors: true },
  );
  let refunded = Number(result.rows[0]?.refunded ?? 0);
  if (!refunded) {
    // A resilience retry after a committed response loss sees no open row.
    // Only this invocation's actual refund, not another caller's, is returned.
    const prior = await queryWithResilience(() => getDb()
      .select({ refunded: sql<number>`-${tokenUsage.tokens}` })
      .from(tokenUsage)
      .where(and(
        eq(tokenUsage.userId, userId),
        eq(tokenUsage.operation, 'partial_refund'),
        sql`${tokenUsage.metadata}->>'refundedUsageId' = ${reservationId}::uuid::text`,
        sql`${tokenUsage.metadata}->>'releaseId' = ${releaseId}::text`,
      ))
      .limit(1), { retryWrappedTransientErrors: true });
    refunded = Number(prior[0]?.refunded ?? 0);
  }
  const remaining = await getTokenBalance(userId);
  return { refunded, remaining };
}

// ---------------------------------------------------------------------------
// Step Usage Tracking
// ---------------------------------------------------------------------------

/**
 * Record per-step usage against a reservation (audit only).
 *
 * Inserts a token_usage row with operation 'pipeline_step' and metadata
 * linking to the reservation. No additional deduction — the tokens were
 * already reserved upfront.
 */
export async function recordStepUsage(
  userId: string,
  reservationId: string,
  stepId: string,
  tokensUsed: number,
): Promise<void> {
  if (tokensUsed <= 0 || reservationId === 'free') return;

  const { getNeonSql, queryWithResilience } = await import('../db/client');
  const neonSql = getNeonSql();

  const metadata = JSON.stringify({
    reservationId,
    stepId,
    type: 'pipeline_step_audit',
  });

  // Verify the reservation belongs to this user and get source
  const rows = await queryWithResilience(() =>
    neonSql`
      SELECT user_id, source FROM token_usage
      WHERE id = ${reservationId}::uuid AND user_id = ${userId}
      LIMIT 1
    `
  );

  if (rows.length === 0) return;

  const row = rows[0] as { user_id: string; source: string };
  const source = row.source;

  await queryWithResilience(() =>
    neonSql`
      INSERT INTO token_usage (user_id, operation, tokens, source, metadata)
      VALUES (${userId}, 'pipeline_step', ${tokensUsed}, ${source}, ${metadata}::jsonb)
    `
  );
}
