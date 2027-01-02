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
 * downloaded or read is still refunded.
 */

export const maxDuration = 10; // API_MAX_DURATION_SIMPLE_S

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import { getDb, queryWithResilience } from '@/lib/db/client';
import { generationJobs } from '@/lib/db/schema';
import { withApiMiddleware } from '@/lib/api/middleware';
import { refundTokens } from '@/lib/tokens/service';
import { captureException } from '@/lib/monitoring/sentry-server';
import { redactedJson } from '@/lib/api/errors';
import { withEgressGuard } from '@/lib/security/egressGuard';

const refundSchema = z.object({
  usageId: z.string().min(1).max(100),
});

async function POST_impl(request: NextRequest) {
  const mid = await withApiMiddleware(request, {
    requireAuth: true,
    rateLimit: true,
    rateLimitConfig: { key: (id) => `refund:${id}`, max: 3, windowSeconds: 60 },
    validate: refundSchema,
  });
  if (mid.error) return mid.error;

  const { usageId } = mid.body as z.infer<typeof refundSchema>;

  try {
    const [delivered] = await queryWithResilience(() =>
      getDb()
        .select({ id: generationJobs.id })
        .from(generationJobs)
        .where(and(
          eq(generationJobs.userId, mid.userId!),
          eq(generationJobs.tokenUsageId, usageId),
          eq(generationJobs.status, 'completed'),
          eq(generationJobs.imported, 1),
        ))
        .limit(1)
    );
    if (delivered) {
      return NextResponse.json(
        { error: 'This generation finished, so its tokens cannot be refunded.' },
        { status: 409 },
      );
    }

    // 3. Refund tokens
    await refundTokens(mid.userId!, usageId);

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
export const POST = withEgressGuard(POST_impl);
