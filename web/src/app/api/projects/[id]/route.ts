import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withApiMiddleware } from '@/lib/api/middleware';
import { getProject, updateProject, deleteProject } from '@/lib/projects/service';
import { getPublishedScene, saveProject } from '@/lib/projects/scenes';
import { SCENE_LIMITS } from '@/lib/projects/limits';
import { zSceneItems } from '@/lib/projects/sceneList';
import { readSceneId } from '@/lib/scenes/sceneSetKeys';
import { captureException } from '@/lib/monitoring/sentry-server';
import { apiError, notFound, internalError } from '@/lib/api/errors';
import { withEgressGuard } from '@/lib/security/egressGuard';

const updateProjectSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  sceneData: z.record(z.string(), z.unknown()).optional(),
  thumbnail: z.string().max(500_000).nullable().optional(),
  entityCount: z.number().int().nonnegative().optional(),
  // A save of all scenes (#10600).
  baseRevision: z.number().int().nonnegative().optional(),
  saveId: z.string().min(1).max(64).optional(),
  scenes: zSceneItems.optional(),
}).refine(
  ({ baseRevision, saveId, sceneData, scenes }) => (baseRevision === undefined
    ? saveId === undefined && scenes === undefined
    : saveId !== undefined && sceneData !== undefined),
  'baseRevision, saveId and sceneData belong together',
).refine(
  ({ sceneData, scenes }) => scenes === undefined || scenes.some(({ id, version }) => version === null && id === readSceneId(sceneData)),
  'The open scene must be in the list, without a version',
);

/**
 * GET /api/projects/[id]
 * Load a single project by ID.
 */
async function GET_impl(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const mid = await withApiMiddleware(req, {
    requireAuth: true,
    rateLimit: true,
    rateLimitConfig: { key: (id) => `user:project-get:${id}`, max: 30, windowSeconds: 60, distributed: false },
  });
  if (mid.error) return mid.error;

  const { id } = await params;

  try {
    const project = await getProject(mid.userId!, id);

    if (!project) {
      return notFound('Project not found');
    }

    // Only a project from before needs it. From then on its list says which scene is the first.
    if (project.scenes === null) return NextResponse.json({ ...project, publishedScene: await getPublishedScene(id) });
    return NextResponse.json(project);
  } catch (error) {
    captureException(error, { route: '/api/projects/[id]', method: 'GET' });
    return internalError();
  }
}

/**
 * PUT /api/projects/[id]
 * Update a project.
 * Body: { name?: string, sceneData?: object, thumbnail?: string, entityCount?: number }
 *
 * With `baseRevision` and `saveId` it saves the open scene and the list of `scenes` together,
 * and answers `{ saveRevision, updatedAt }`. 409 `SAVE_CONFLICT`: someone else has saved since.
 * 409 `SCENES_MISSING`: content has to be sent to `/scenes/[version]` first.
 * 413 `PROJECT_TOO_BIG`: all scenes together are over the limit.
 */
async function PUT_impl(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const mid = await withApiMiddleware(req, {
    requireAuth: true,
    rateLimit: true,
    rateLimitConfig: { key: (id) => `user:project-put:${id}`, max: 10, windowSeconds: 60, distributed: false },
    validate: updateProjectSchema,
  });
  if (mid.error) return mid.error;

  const { id } = await params;
  const body = mid.body as z.infer<typeof updateProjectSchema>;

  const updates: {
    name?: string;
    sceneData?: unknown;
    thumbnail?: string | null;
    entityCount?: number;
  } = {};

  if (body.name !== undefined) updates.name = body.name;
  if (body.sceneData !== undefined) updates.sceneData = body.sceneData;
  if (body.thumbnail !== undefined) updates.thumbnail = body.thumbnail;
  if (body.entityCount !== undefined) updates.entityCount = body.entityCount;

  try {
    if (body.baseRevision !== undefined) {
      const { baseRevision, saveId, scenes, sceneData, ...rest } = body;
      const result = await saveProject(mid.userId!, id, { ...rest, sceneData: sceneData!, baseRevision, saveId: saveId!, scenes });
      switch (result.status) {
        case 'saved':
          return NextResponse.json({ saveRevision: result.saveRevision, updatedAt: result.updatedAt });
        case 'not_found':
          return notFound('Project not found');
        case 'conflict':
          return apiError(409, 'This project was saved in another tab or on another computer.', 'SAVE_CONFLICT',
            { saveRevision: result.saveRevision, saveId: result.saveId });
        case 'missing':
          return apiError(409, 'Some scenes have to be sent first.', 'SCENES_MISSING', { versions: result.versions });
        case 'too_big':
          return apiError(413, `The scenes of a project can be at most ${SCENE_LIMITS.bytesListed / 1_000_000} MB together.`, 'PROJECT_TOO_BIG');
        case 'list_required':
          return apiError(409, 'Another scene of this project is stored as the open one. Send the list of scenes.', 'SCENES_REQUIRED');
      }
    }

    const project = await updateProject(mid.userId!, id, updates);

    if (!project) {
      if (body.sceneData !== undefined && await getProject(mid.userId!, id)) {
        return apiError(409, 'This project was saved by a newer version of the editor. Reload the page.', 'EDITOR_OUTDATED');
      }
      return notFound('Project not found');
    }

    return NextResponse.json(project);
  } catch (error) {
    captureException(error, { route: '/api/projects/[id]', method: 'PUT' });
    return internalError();
  }
}

/**
 * DELETE /api/projects/[id]
 * Delete a project.
 */
async function DELETE_impl(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const mid = await withApiMiddleware(req, {
    requireAuth: true,
    rateLimit: true,
    rateLimitConfig: { key: (id) => `user:project-delete:${id}`, max: 10, windowSeconds: 60, distributed: false },
  });
  if (mid.error) return mid.error;

  const { id } = await params;

  try {
    const deleted = await deleteProject(mid.userId!, id);

    if (!deleted) {
      return notFound('Project not found');
    }

    return new NextResponse(null, { status: 204 });
  } catch (error) {
    captureException(error, { route: '/api/projects/[id]', method: 'DELETE' });
    return internalError();
  }
}

// Egress guard (#9736): every response this route returns leaves through the
// one redaction chokepoint. See `src/lib/security/egressGuard.ts`.
export const GET = withEgressGuard(GET_impl);
export const PUT = withEgressGuard(PUT_impl);
export const DELETE = withEgressGuard(DELETE_impl);
