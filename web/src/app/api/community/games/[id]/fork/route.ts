import { NextRequest, NextResponse } from 'next/server';
import { getDb, queryWithResilience } from '@/lib/db/client';
import { publishedGames, projects, gameForks, users } from '@/lib/db/schema';
import { eq, and } from 'drizzle-orm';
import { withApiMiddleware } from '@/lib/api/middleware';
import { captureException } from '@/lib/monitoring/sentry-server';
import { PROJECT_LIMITS } from '@/lib/projects/limits';
import { getSceneToPublish, isTooBigToSend } from '@/lib/projects/scenes';
import { withOwnScreensOnly } from '@/lib/scenes/sceneSetKeys';
import { redactedJson } from '@/lib/api/errors';
import { withEgressGuard } from '@/lib/security/egressGuard';
import { isPublishedSceneData } from '@/lib/storage/publishedGameStorage';
import { quarantineRemixedScripts } from '@/lib/security/remixSanitizer';

export const dynamic = 'force-dynamic';

async function POST_impl(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const mid = await withApiMiddleware(req, {
      requireAuth: true,
      rateLimit: true,
      rateLimitConfig: { key: (id) => `fork:${id}`, max: 10, windowSeconds: 60 },
    });
    if (mid.error) return mid.error;

    const { id: gameId } = await params;

    // Fetch the published game
    const [game] = await queryWithResilience(() => getDb()
      .select()
      .from(publishedGames)
      .where(eq(publishedGames.id, gameId))
      .limit(1));

    if (!game || game.status !== 'published') {
      return NextResponse.json({ error: 'Game not found' }, { status: 404 });
    }

    // New publications copy their saved revision. Looking up the live project
    // would expose changes the creator has not published yet.
    let sourceScene: unknown = game.publishedSceneData;
    let entityCount = 0;
    let formatVersion = 1;
    if (sourceScene == null) {
      const [originalProject] = await queryWithResilience(() => getDb()
        .select()
        .from(projects)
        .where(and(eq(projects.id, game.projectId), eq(projects.userId, game.userId)))
        .limit(1));
      if (!originalProject) {
        return NextResponse.json({ error: 'Original project not found' }, { status: 404 });
      }
      // The scene that was open at the last save can be one that the creator has not published.
      const found = await getSceneToPublish(originalProject);
      if ('problem' in found) return NextResponse.json({ error: 'Original project not found' }, { status: 404 });
      sourceScene = found.sceneData;
      entityCount = originalProject.entityCount;
      formatVersion = originalProject.formatVersion;
    } else if (isPublishedSceneData(sourceScene)) {
      entityCount = Array.isArray(sourceScene.entities) ? sourceScene.entities.length : 0;
      if (typeof sourceScene.formatVersion === 'number' &&
          Number.isSafeInteger(sourceScene.formatVersion) && sourceScene.formatVersion > 0) {
        formatVersion = sourceScene.formatVersion;
      }
    }
    if (!isPublishedSceneData(sourceScene)) {
      throw new Error('Invalid publication snapshot');
    }
    // #10575 adds `toRemixScene` here. It leaves out other things, so both are needed.
    const { sceneData, quarantined } = quarantineRemixedScripts(withOwnScreensOnly(sourceScene));
    // The editor could not open the copy.
    if (isTooBigToSend(sceneData)) {
      return NextResponse.json({ error: 'This game is too big to copy.' }, { status: 413 });
    }

    // Check project limit for user's tier
    const [user] = await queryWithResilience(() => getDb()
      .select({ tier: users.tier })
      .from(users)
      .where(eq(users.id, mid.userId!))
      .limit(1));

    const userProjects = await queryWithResilience(() => getDb()
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.userId, mid.userId!)));

    // Fork limits cap pro at 999 (unlike PROJECT_LIMITS.pro = Infinity)
    // to keep the fork table manageable for community queries.
    const FORK_LIMITS: Record<string, number> = {
      starter: PROJECT_LIMITS.starter,
      hobbyist: PROJECT_LIMITS.hobbyist,
      creator: PROJECT_LIMITS.creator,
      pro: 999,
    };
    const tier = user?.tier ?? 'starter';
    const limit = FORK_LIMITS[tier] ?? FORK_LIMITS.starter;
    if (userProjects.length >= limit) {
      return NextResponse.json(
        { error: 'Project limit reached for your tier' },
        { status: 403 }
      );
    }

    // Create new project with forked data
    const [newProject] = await queryWithResilience(() => getDb()
      .insert(projects)
      .values({
        userId: mid.userId!,
        name: `${game.title} (Fork)`,
        sceneData,
        entityCount,
        formatVersion,
      })
      .returning());

    // Record the fork
    await queryWithResilience(() => getDb().insert(gameForks).values({
      originalGameId: gameId,
      forkedProjectId: newProject.id,
      userId: mid.userId!,
    }));

    return NextResponse.json({ projectId: newProject.id, quarantinedScripts: quarantined }, { status: 201 });
  } catch (error) {
    captureException(error, { route: '/api/community/games/[id]/fork' });
    return redactedJson({ error: 'Failed to fork game' }, { status: 500 });
  }
}

// Egress guard (#9736): every response this route returns leaves through the
// one redaction chokepoint. See `src/lib/security/egressGuard.ts`.
export const POST = withEgressGuard(POST_impl);
