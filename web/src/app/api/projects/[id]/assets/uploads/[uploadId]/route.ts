import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withApiMiddleware } from '@/lib/api/middleware';
import { apiError, internalError, notFound } from '@/lib/api/errors';
import { isProjectAssetStorageEnabled } from '@/lib/config/projectAssetStorage';
import { captureException } from '@/lib/monitoring/sentry-server';
import { AssetRefusedError } from '@/lib/projectAssets/inspect';
import { completeAssetUpload } from '@/lib/projectAssets/store';
import { withEgressGuard } from '@/lib/security/egressGuard';

/** Reading, checking and copying 50 MB. */
export const maxDuration = 60;

const uuid = z.string().uuid();

/** POST /api/projects/[id]/assets/uploads/[uploadId]: the bytes have arrived; check and keep them. */
async function POST_impl(req: NextRequest, { params }: { params: Promise<{ id: string; uploadId: string }> }) {
  const mid = await withApiMiddleware(req, {
    requireAuth: true,
    rateLimit: true,
    rateLimitConfig: { key: (id) => `user:project-assets-complete:${id}`, max: 120, windowSeconds: 60 },
  });
  if (mid.error) return mid.error;
  if (!isProjectAssetStorageEnabled()) {
    return apiError(503, 'File storage is not set up on this server.', 'ASSET_STORAGE_UNAVAILABLE');
  }
  const { id, uploadId } = await params;
  if (!uuid.safeParse(id).success || !uuid.safeParse(uploadId).success) return notFound('Upload not found');
  try {
    const status = await completeAssetUpload(mid.userId!, id, uploadId);
    if (status === 'busy') {
      const response = apiError(429, 'Other files of yours are being checked. Try again in a moment.', 'UPLOAD_BUSY');
      response.headers.set('Retry-After', '2');
      return response;
    }
    return status === 'stored' ? NextResponse.json({ status }) : notFound('Upload not found');
  } catch (error) {
    if (error instanceof AssetRefusedError) return apiError(422, error.message, 'ASSET_REFUSED');
    captureException(error, { route: '/api/projects/[id]/assets/uploads/[uploadId]' });
    return internalError();
  }
}

// Egress guard (#9736): every response this route returns leaves through the
// one redaction chokepoint. See `src/lib/security/egressGuard.ts`.
export const POST = withEgressGuard(POST_impl);
