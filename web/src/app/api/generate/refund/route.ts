/**
 * POST /api/generate/refund — refund tokens for a failed generation job.
 *
 * Idempotent: checks metadata->>'refundedUsageId' before crediting to prevent
 * double-refund when both server and client race to trigger a refund.
 * Requires the `usageId` returned by the original generate endpoint.
 *
 * Refused with 409 when the job of that charge finished and its result was taken
 * into the editor. `completed` alone does not refuse: the durable callback
 * writes it before the result is downloaded, and a result that could not be
 * downloaded or read is still refunded. A provider-status failure is not a
 * download failure: when the authoritative row completed, refuse the former
 * even before import. PUT is the explicit, guarded failure-claim protocol:
 * a client must not fall back to legacy POST if an older deployment has no
 * PUT handler. Old clients and genuine failures reading the authoritative
 * saved artifact retain the existing imported-result rule on POST.
 */

export const maxDuration = 10; // API_MAX_DURATION_SIMPLE_S

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { getDb, queryWithResilience } from '@/lib/db/client';
import { generationJobs } from '@/lib/db/schema';
import { withApiMiddleware } from '@/lib/api/middleware';
import { refundTokens } from '@/lib/tokens/service';
import { captureException } from '@/lib/monitoring/sentry-server';
import { redactedJson } from '@/lib/api/errors';
import { withEgressGuard } from '@/lib/security/egressGuard';

const refundSchema = z.object({
  usageId: z.string().min(1).max(100).nullable(),
  providerFailure: z.boolean().optional(),
  generationJobId: z.uuid().optional(),
}).refine((body) => body.providerFailure !== true || body.generationJobId !== undefined, { message: 'A provider failure needs its saved job ID' })
  .refine((body) => body.usageId !== null || body.providerFailure === true, { message: 'A legacy refund needs its usage ID' });

async function refundOrClaim(request: NextRequest, requireClaim: boolean) {
  const mid = await withApiMiddleware(request, {
    requireAuth: true,
    rateLimit: true,
    rateLimitConfig: { key: (id) => `refund:${id}`, max: 3, windowSeconds: 60 },
    validate: refundSchema,
  });
  if (mid.error) return mid.error;

  const { usageId, providerFailure, generationJobId } = mid.body as z.infer<typeof refundSchema>;
  if (requireClaim && providerFailure !== true) {
    return NextResponse.json({ error: 'A saved generation failure claim is required' }, { status: 422 });
  }
  const guarded = providerFailure === true && generationJobId !== undefined;
  const charge = usageId !== null && usageId !== 'free';

  try {
    const [delivered] = charge ? await queryWithResilience(() =>
      getDb()
        .select({ id: generationJobs.id })
        .from(generationJobs)
        .where(and(
          eq(generationJobs.userId, mid.userId!),
          eq(generationJobs.tokenUsageId, usageId),
          eq(generationJobs.status, 'completed'),
          ...(providerFailure === true ? [] : [eq(generationJobs.imported, 1)]),
        ))
        .limit(1)
    ) : [];
    if (delivered) {
      return NextResponse.json(
        { error: 'This generation finished, so its tokens cannot be refunded.' },
        { status: 409 },
      );
    }

    if (guarded) {
      // Compete with the durable callback on the same authenticated row.
      // Its finalizer only updates nonterminal rows; this atomic claim likewise
      // cannot overwrite a completed row even when it wins after our lookup.
      const owns = and(eq(generationJobs.id, generationJobId), eq(generationJobs.userId, mid.userId!),
        usageId === null ? isNull(generationJobs.tokenUsageId) : eq(generationJobs.tokenUsageId, usageId));
      await queryWithResilience(() => getDb().update(generationJobs)
        .set({ status: 'failed', completedAt: new Date(), updatedAt: new Date() })
        .where(and(owns, inArray(generationJobs.status, ['pending', 'processing', 'downloading']))));
      const [claimed] = await queryWithResilience(() => getDb().select({ status: generationJobs.status }).from(generationJobs).where(owns).limit(1));
      if (!claimed) return NextResponse.json({ error: 'Saved generation not found' }, { status: 404 });
      if (claimed.status !== 'failed' && claimed.status !== 'cancelled') {
        return NextResponse.json({ error: 'This generation finished, so its tokens cannot be refunded.' }, { status: 409 });
      }
      // The receipt confirms the authoritative row status. A failed refund
      // returns 500 (no receipt); the client must reconcile, never PATCH a
      // guessed terminal state. No-charge rows claim without refunding.
      const refunded = charge ? (await refundTokens(mid.userId!, usageId)).refunded : false;
      return NextResponse.json({ success: true, claimed: true, status: claimed.status, refunded });
    }

    // 3. Refund tokens
    if (usageId !== null) await refundTokens(mid.userId!, usageId);

    return NextResponse.json({
      success: true,
    });
  } catch (err) {
    captureException(err, { route: '/api/generate/refund', usageId });
    return redactedJson({ error: 'Refund failed' }, { status: 500 });
  }
}

// Egress guard (#9736): every response this route returns leaves through the
// one redaction chokepoint. See `src/lib/security/egressGuard.ts`.
export const POST = withEgressGuard((request: NextRequest) => refundOrClaim(request, false));
export const PUT = withEgressGuard((request: NextRequest) => refundOrClaim(request, true));
