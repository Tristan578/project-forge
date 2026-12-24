import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withApiMiddleware } from '@/lib/api/middleware';
import { getSceneVersion, storeSceneVersion } from '@/lib/projects/scenes';
import { describeSceneStorageLimit, SCENE_LIMITS } from '@/lib/projects/limits';
import { hasUnstorableText, zSceneVersion } from '@/lib/projects/sceneList';
import { sceneVersion } from '@/lib/projects/sceneVersion';
import { captureException } from '@/lib/monitoring/sentry-server';
import { apiError, notFound, internalError } from '@/lib/api/errors';
import { withEgressGuard } from '@/lib/security/egressGuard';

type Params = { params: Promise<{ id: string; version: string }> };

const zParams = z.object({ id: z.uuid(), version: zSceneVersion });
// As it is, not copied key by key: the hash is of exactly what was sent.
const zBody = z.object({
  data: z.custom<object>((value) => typeof value === 'object' && value !== null && !Array.isArray(value), 'A scene must be an object'),
});

/**
 * GET /api/projects/[id]/scenes/[version]
 * The content of one scene, as `{ data }`. The project's list says which versions there are.
 */
async function GET_impl(req: NextRequest, { params }: Params) {
  const mid = await withApiMiddleware(req, {
    requireAuth: true,
    rateLimit: true,
    // Opening a project loads all its scenes at once.
    rateLimitConfig: { key: (id) => `user:scene-get:${id}`, max: 1000, windowSeconds: 60, distributed: false },
  });
  if (mid.error) return mid.error;
  const target = zParams.safeParse(await params);
  if (!target.success) return notFound('Scene not found');

  try {
    const scene = await getSceneVersion(mid.userId!, target.data.id, target.data.version);
    return scene ? NextResponse.json(scene) : notFound('Scene not found');
  } catch (error) {
    captureException(error, { route: '/api/projects/[id]/scenes/[version]', method: 'GET' });
    return internalError();
  }
}

/**
 * PUT /api/projects/[id]/scenes/[version]
 * Store the content of one scene under the SHA-256 of that content. It becomes part of the
 * project when `PUT /api/projects/[id]` lists it.
 * Body: { data: object }
 *
 * 413 `SCENE_TOO_BIG` or `STORAGE_FULL`; 422 `WRONG_VERSION` when the hash is another one, `BAD_TEXT` for a
 * NUL character or half of an emoji.
 */
async function PUT_impl(req: NextRequest, { params }: Params) {
  const mid = await withApiMiddleware(req, {
    requireAuth: true,
    rateLimit: true,
    rateLimitConfig: { key: (id) => `user:scene-put:${id}`, max: 240, windowSeconds: 60, distributed: false },
    validate: zBody,
  });
  if (mid.error) return mid.error;
  const target = zParams.safeParse(await params);
  if (!target.success) return notFound('Project not found');

  try {
    const { data } = mid.body as z.infer<typeof zBody>;
    if (new TextEncoder().encode(JSON.stringify(data)).length > SCENE_LIMITS.bytesPerRequest) {
      return apiError(413, `A scene can be at most ${SCENE_LIMITS.bytesPerRequest / 1_000_000} MB.`, 'SCENE_TOO_BIG');
    }
    if (hasUnstorableText(JSON.stringify(data))) {
      return apiError(422, 'The scene has text that cannot be stored: a NUL character or half of an emoji.', 'BAD_TEXT');
    }
    if (await sceneVersion(data) !== target.data.version) return apiError(422, 'This is not the hash of this scene.', 'WRONG_VERSION');
    const { tier } = mid.authContext!.user;
    switch (await storeSceneVersion(mid.userId!, tier, target.data.id, target.data.version, data)) {
      case 'stored':
        return new NextResponse(null, { status: 204 });
      case 'not_found':
        return notFound('Project not found');
      case 'storage_full':
        return apiError(413, describeSceneStorageLimit(tier), 'STORAGE_FULL');
    }
  } catch (error) {
    captureException(error, { route: '/api/projects/[id]/scenes/[version]', method: 'PUT' });
    return internalError();
  }
}

// Egress guard (#9736): every response this route returns leaves through the
// one redaction chokepoint. See `src/lib/security/egressGuard.ts`.
export const GET = withEgressGuard(GET_impl);
export const PUT = withEgressGuard(PUT_impl);
