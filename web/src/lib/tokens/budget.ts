/**
 * Token budget reservation for game creation pipelines.
 *
 * Wraps the existing token service with pipeline-specific operations:
 * - reserveTokenBudget(): deducts the high-variance estimate upfront
 * - releaseUnusedBudget(): refunds the difference (reserved - actual)
 * - deductFromReservation(): pays for one generation out of the reservation
 * - recordStepUsage(): inserts audit rows per-step (no additional deduction)
 *
 * No new DB tables — uses existing token_usage table with metadata.
 *
 * Spec: specs/2026-04-12-e1-pipeline-integration.md (Deliverable 3)
 */

import { deductTokens, refundTokenAmount, getTokenBalance } from './service';
import type { TokenBalance } from './service';
import type { BuildStep } from './buildStep';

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
 * Uses refundTokenAmount() with a reservationId, so the refund is idempotent: its
 * INSERT is guarded by ON CONFLICT DO NOTHING against the UNIQUE partial index
 * uq_token_usage_refund_idempotent (#8662), crediting at most once even on retry.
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

  // Look up the original reservation to find reserved amount
  // We use getTokenBalance to get current state, but the reserved amount
  // is tracked via metadata on the original usage record
  const { getNeonSql, queryWithResilience } = await import('../db/client');
  const neonSql = getNeonSql();

  // Closed before it is refunded: a generation that arrives later finds no reservation to
  // draw on, and cannot spend tokens that have been given back.
  const rows = await queryWithResilience(() =>
    neonSql`
      UPDATE token_usage
      SET metadata = COALESCE(metadata, '{}'::jsonb) || '{"released": true}'::jsonb
      WHERE id = ${reservationId}::uuid
        AND user_id = ${userId}::uuid
        AND operation = 'pipeline_reserve'
      RETURNING tokens
    `
  );

  if (rows.length === 0) {
    const remaining = await getTokenBalance(userId);
    return { refunded: 0, remaining };
  }

  const reserved = (rows[0] as { tokens: number }).tokens;
  const refundAmount = Math.max(0, reserved - actualUsed);

  if (refundAmount > 0) {
    await refundTokenAmount(
      userId,
      refundAmount,
      'pipeline_unused_budget',
      reservationId,
    );
  }

  const remaining = await getTokenBalance(userId);
  return { refunded: refundAmount, remaining };
}

// ---------------------------------------------------------------------------
// Paying for a generation
// ---------------------------------------------------------------------------

interface PoolSplit {
  monthly: number;
  addon: number;
}

/** Whether this is a reservation of this user that is not released and has tokens left. */
export async function holdsReservedTokens(userId: string, reservationId: string): Promise<boolean> {
  const { getNeonSql, queryWithResilience } = await import('../db/client');
  const neonSql = getNeonSql();
  const rows = await queryWithResilience(() =>
    neonSql`
      SELECT id
      FROM token_usage
      WHERE id = ${reservationId}::uuid
        AND user_id = ${userId}::uuid
        AND operation = 'pipeline_reserve'
        AND tokens > 0
        AND NOT COALESCE(metadata, '{}'::jsonb) ? 'released'
    `
  );
  return rows.length > 0;
}

/**
 * Pay for a generation with tokens that the build has reserved, and not with the balance a
 * second time (#10035).
 *
 * The tokens move from the row of the reservation to a row of the generation, in one
 * statement. So the ledger holds each of them once, `releaseUnusedBudget` gives back what is
 * left, and `refundTokens` gives back a generation that failed, in whichever order they run.
 * A step pays once: a second request for it finds its id on the reservation.
 *
 * @returns The usage id to refund, or null when the reservation cannot pay: it is not this
 * user's, it is released, too little is left, or the step has been paid for.
 */
export async function deductFromReservation(
  userId: string,
  { reservationId, stepId }: BuildStep,
  operation: string,
  tokenCost: number,
  provider?: string,
  metadata?: Record<string, unknown>,
  attempt = 0,
  usageId: string = crypto.randomUUID(),
): Promise<string | null> {
  if (tokenCost <= 0) return 'free';

  const { getNeonSql, queryWithResilience } = await import('../db/client');
  const neonSql = getNeonSql();
  const [reservation] = (await queryWithResilience(() =>
    neonSql`
      SELECT tokens, metadata
      FROM token_usage
      WHERE id = ${reservationId}::uuid
        AND user_id = ${userId}::uuid
        AND operation = 'pipeline_reserve'
      LIMIT 1
    `
  )) as { tokens: number; metadata: { _split?: PoolSplit; released?: boolean; paidSteps?: string[] } | null }[];
  const { _split: split, released, paidSteps = [] } = reservation?.metadata ?? {};
  if (!reservation || !split || released || paidSteps.includes(stepId) || reservation.tokens < tokenCost) return null;

  const monthly = Math.min(split.monthly, tokenCost);
  const addon = tokenCost - monthly;
  const left = JSON.stringify({
    _split: { monthly: split.monthly - monthly, addon: split.addon - addon },
    paidSteps: [...paidSteps, stepId],
  });
  const paid = JSON.stringify({ ...metadata, reservationId, stepId, _split: { monthly, addon } });
  const rows = await queryWithResilience(() =>
    neonSql`
      WITH reservation AS (
        UPDATE token_usage
        SET tokens = tokens - ${tokenCost}, metadata = metadata || ${left}::jsonb
        WHERE id = ${reservationId}::uuid
          AND tokens = ${reservation.tokens}
          AND NOT metadata ? 'released'
        RETURNING source
      )
      INSERT INTO token_usage (id, user_id, operation, tokens, source, provider, metadata)
      SELECT ${usageId}::uuid, ${userId}::uuid, ${operation}, ${tokenCost}, source, ${provider ?? null}, ${paid}::jsonb
      FROM reservation
      RETURNING id
    `
  );
  if (rows.length > 0) return usageId;
  // When the answer to a payment is lost, the statement runs again and finds it done.
  const paidBefore = await queryWithResilience(() => neonSql`SELECT id FROM token_usage WHERE id = ${usageId}::uuid`);
  if (paidBefore.length > 0) return usageId;
  // Another step was paid for, or the build ended, between the read and the write.
  return attempt < 3
    ? deductFromReservation(userId, { reservationId, stepId }, operation, tokenCost, provider, metadata, attempt + 1, usageId)
    : null;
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
