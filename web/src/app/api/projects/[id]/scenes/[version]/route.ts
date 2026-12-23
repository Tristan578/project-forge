import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withApiMiddleware } from '@/lib/api/middleware';
import { getSceneVersion, storeSceneVersion } from '@/lib/projects/scenes';
import { zSceneVersion } from '@/lib/projects/sceneList';
import { captureException } from '@/lib/monitoring/sentry-server';
import { notFound, internalError } from '@/lib/api/errors';
import { withEgressGuard } from '@/lib/security/egressGuard';

type Params = { params: Promise<{ id: string; version: string }> };

const zParams = z.object({ id: z.uuid(), version: zSceneVersion });
const zBody = z.object({ data: z.record(z.string(), z.unknown()) });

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
 */
async function PUT_impl(req: NextRequest, { params }: Params) {
  const mid = await withApiMiddleware(req, {
    requireAuth: true,
    rateLimit: true,
    rateLimitConfig: { key: (id) => `user:scene-put:${id}`, max: 600, windowSeconds: 60, distributed: false },
    validate: zBody,
  });
  if (mid.error) return mid.error;
  const target = zParams.safeParse(await params);
  if (!target.success) return notFound('Project not found');

  try {
    const stored = await storeSceneVersion(mid.userId!, target.data.id, target.data.version, (mid.body as z.infer<typeof zBody>).data);
    return stored ? new NextResponse(null, { status: 204 }) : notFound('Project not found');
  } catch (error) {
    captureException(error, { route: '/api/projects/[id]/scenes/[version]', method: 'PUT' });
    return internalError();
  }
}

// Egress guard (#9736): every response this route returns leaves through the
// one redaction chokepoint. See `src/lib/security/egressGuard.ts`.
export const GET = withEgressGuard(GET_impl);
export const PUT = withEgressGuard(PUT_impl);
