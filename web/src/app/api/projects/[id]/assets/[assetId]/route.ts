import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withApiMiddleware } from '@/lib/api/middleware';
import { apiError, internalError, notFound } from '@/lib/api/errors';
import { isProjectAssetStorageEnabled } from '@/lib/config/projectAssetStorage';
import { captureException } from '@/lib/monitoring/sentry-server';
import { deleteProjectAsset } from '@/lib/projectAssets/store';
import { withEgressGuard } from '@/lib/security/egressGuard';

const uuid = z.string().uuid();

/** DELETE /api/projects/[id]/assets/[assetId]: the project no longer needs this file. */
async function DELETE_impl(req: NextRequest, { params }: { params: Promise<{ id: string; assetId: string }> }) {
  const mid = await withApiMiddleware(req, {
    requireAuth: true,
    rateLimit: true,
    rateLimitConfig: { key: (id) => `user:project-assets-delete:${id}`, max: 120, windowSeconds: 60 },
  });
  if (mid.error) return mid.error;
  if (!isProjectAssetStorageEnabled()) {
    return apiError(503, 'File storage is not set up on this server.', 'ASSET_STORAGE_UNAVAILABLE');
  }
  const { id, assetId } = await params;
  if (!uuid.safeParse(id).success || !uuid.safeParse(assetId).success) return notFound('File not found');
  try {
    return await deleteProjectAsset(mid.userId!, id, assetId)
      ? NextResponse.json({ status: 'deleted' })
      : notFound('File not found');
  } catch (error) {
    captureException(error, { route: '/api/projects/[id]/assets/[assetId]', method: 'DELETE' });
    return internalError();
  }
}

// Egress guard (#9736): every response this route returns leaves through the
// one redaction chokepoint. See `src/lib/security/egressGuard.ts`.
export const DELETE = withEgressGuard(DELETE_impl);
