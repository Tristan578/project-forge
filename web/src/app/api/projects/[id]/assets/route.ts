import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withApiMiddleware } from '@/lib/api/middleware';
import { apiError, internalError, notFound } from '@/lib/api/errors';
import { PROJECT_ASSET_KINDS, PROJECT_ASSET_LIMITS } from '@/lib/config/projectAssets';
import { isProjectAssetStorageEnabled } from '@/lib/config/projectAssetStorage';
import { captureException } from '@/lib/monitoring/sentry-server';
import { beginAssetUpload, listProjectAssets, storageUsage } from '@/lib/projectAssets/store';
import { withEgressGuard } from '@/lib/security/egressGuard';

const projectId = z.string().uuid();
const newAsset = z.object({
  assetId: z.string().uuid(),
  kind: z.enum(PROJECT_ASSET_KINDS),
  name: z.string().trim().min(1).max(255),
  contentType: z.string().regex(/^[a-z]+\/[a-z0-9.+-]+$/).max(100),
  byteSize: z.number().int().positive().max(PROJECT_ASSET_LIMITS.fileBytes),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

const megabytes = (bytes: number) => `${Math.round(bytes / (1024 * 1024)).toLocaleString('en-US')} MB`;

const storageOff = () =>
  apiError(503, 'File storage is not set up on this server.', 'ASSET_STORAGE_UNAVAILABLE');

/** GET /api/projects/[id]/assets: the project's files, with addresses that last 15 minutes. */
async function GET_impl(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const mid = await withApiMiddleware(req, {
    requireAuth: true,
    rateLimit: true,
    rateLimitConfig: { key: (id) => `user:project-assets-list:${id}`, max: 60, windowSeconds: 60, distributed: false },
  });
  if (mid.error) return mid.error;
  if (!isProjectAssetStorageEnabled()) return storageOff();
  const id = projectId.safeParse((await params).id);
  if (!id.success) return notFound('Project not found');
  try {
    const [assets, storage] = await Promise.all([
      listProjectAssets(mid.userId!, id.data), storageUsage(mid.authContext!.user),
    ]);
    if (!assets) return notFound('Project not found');
    return NextResponse.json({ assets, storage }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    captureException(error, { route: '/api/projects/[id]/assets', method: 'GET' });
    return internalError();
  }
}

/** POST /api/projects/[id]/assets: reserve room for a file, and get an address to upload it to. */
async function POST_impl(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const mid = await withApiMiddleware(req, {
    requireAuth: true,
    rateLimit: true,
    rateLimitConfig: { key: (id) => `user:project-assets-add:${id}`, max: 120, windowSeconds: 60 },
    validate: newAsset,
  });
  if (mid.error) return mid.error;
  if (!isProjectAssetStorageEnabled()) return storageOff();
  const id = projectId.safeParse((await params).id);
  if (!id.success) return notFound('Project not found');
  const { user } = mid.authContext!;
  try {
    const result = await beginAssetUpload(user, id.data, mid.body as z.infer<typeof newAsset>);
    switch (result.status) {
      case 'not_found':
        return notFound('Project not found');
      case 'too_many_files':
        return apiError(403, `A project can hold ${PROJECT_ASSET_LIMITS.filesPerProject} files.`, 'TOO_MANY_FILES');
      case 'over_quota':
        return apiError(
          403,
          `Your plan stores ${megabytes(result.limitBytes)}, and ${megabytes(result.usedBytes)} are in use. Delete projects you do not need, or upgrade.`,
          'STORAGE_LIMIT',
          { usedBytes: result.usedBytes, limitBytes: result.limitBytes },
        );
      default:
        return NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
    }
  } catch (error) {
    captureException(error, { route: '/api/projects/[id]/assets', method: 'POST' });
    return internalError();
  }
}

// Egress guard (#9736): every response this route returns leaves through the
// one redaction chokepoint. See `src/lib/security/egressGuard.ts`.
export const GET = withEgressGuard(GET_impl);
export const POST = withEgressGuard(POST_impl);
