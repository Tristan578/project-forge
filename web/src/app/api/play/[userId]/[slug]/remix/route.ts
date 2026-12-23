import { NextRequest, NextResponse } from 'next/server';
import { getDb, queryWithResilience } from '@/lib/db/client';
import { publishedGames, projects, users, gameForks } from '@/lib/db/schema';
import { eq, and } from 'drizzle-orm';
import { safeAuth } from '@/lib/auth/safe-auth';
import { createProject } from '@/lib/projects/service';
import { getSceneToPublish, isTooBigToSend } from '@/lib/projects/scenes';
import { withOwnScreensOnly } from '@/lib/scenes/sceneSetKeys';
import { rateLimitPublicRoute } from '@/lib/rateLimit';
import { captureException } from '@/lib/monitoring/sentry-server';
import { isPublishedSceneData } from '@/lib/storage/publishedGameStorage';
import { toRemixScene } from '@/lib/security/sceneForOthers';
import { redactedJson } from '@/lib/api/errors';
import { withEgressGuard } from '@/lib/security/egressGuard';

export const dynamic = 'force-dynamic';

/**
 * POST /api/play/[userId]/[slug]/remix
 * Clone a published game's scene data into the authenticated user's project list.
 * Records the fork in the gameForks table for attribution.
 *
 * The copied scene carries the creator's script source, which the remixer's
 * editor would otherwise compile with `Function(...)` on open. Scripts are
 * quarantined (kept, but disabled) on the way across the user boundary, and the
 * creator's file names and prompts are left out — see
 * `@/lib/security/sceneForOthers` and SEC-2 in CLAUDE.md.
 */
async function POST_impl(
  req: NextRequest,
  { params }: { params: Promise<{ userId: string; slug: string }> }
) {
  const limited = await rateLimitPublicRoute(req, 'remix-game', 10, 5 * 60 * 1000);
  if (limited) return limited;

  try {
    // Auth gate — must be signed in to remix
    const { userId: remixerClerkId } = await safeAuth();
    if (!remixerClerkId) {
      return NextResponse.json(
        { error: 'Sign in to remix this game' },
        { status: 401 }
      );
    }

    const { userId: creatorClerkId, slug } = await params;

    // Look up the remixer's internal user ID
    const [remixer] = await queryWithResilience(() =>
      getDb()
        .select({ id: users.id })
        .from(users)
        .where(eq(users.clerkId, remixerClerkId))
        .limit(1)
    );

    if (!remixer) {
      return NextResponse.json(
        { error: 'User account not found' },
        { status: 404 }
      );
    }

    // Look up the creator
    const [creator] = await queryWithResilience(() =>
      getDb()
        .select({ id: users.id })
        .from(users)
        .where(eq(users.clerkId, creatorClerkId))
        .limit(1)
    );

    if (!creator) {
      return NextResponse.json(
        { error: 'Game not found' },
        { status: 404 }
      );
    }

    // Look up the published game
    const [game] = await queryWithResilience(() =>
      getDb()
        .select({
          id: publishedGames.id,
          title: publishedGames.title,
          projectId: publishedGames.projectId,
          status: publishedGames.status,
          publishedSceneData: publishedGames.publishedSceneData,
        })
        .from(publishedGames)
        .where(
          and(
            eq(publishedGames.userId, creator.id),
            eq(publishedGames.slug, slug),
            eq(publishedGames.status, 'published')
          )
        )
        .limit(1)
    );

    if (!game || game.status !== 'published') {
      return NextResponse.json(
        { error: 'Game not found' },
        { status: 404 }
      );
    }

    // Copy exactly the published revision, including when the creator has
    // continued editing. Only legacy rows without a snapshot use project data.
    let publishedScene: unknown = game.publishedSceneData;
    if (publishedScene == null) {
      const [sourceProject] = await queryWithResilience(() => getDb()
        .select({ id: projects.id, sceneData: projects.sceneData, scenes: projects.scenes })
        .from(projects)
        .where(and(eq(projects.id, game.projectId), eq(projects.userId, creator.id)))
        .limit(1));
      if (!sourceProject) {
        return NextResponse.json({ error: 'Game data not found' }, { status: 404 });
      }
      // The scene that was open at the last save can be one that the creator has not published.
      const found = await getSceneToPublish(sourceProject);
      if ('problem' in found) return NextResponse.json({ error: 'Game data not found' }, { status: 404 });
      publishedScene = found.sceneData;
    }
    if (!isPublishedSceneData(publishedScene)) {
      throw new Error('Invalid publication snapshot');
    }

    // Leave the screens of other scenes and the creator's file names and prompts behind,
    // and disable their scripts,
    // before the scene lands in someone else's project. Script source is preserved;
    // the remixer opts in to running it.
    const { sceneData, quarantined } = toRemixScene(withOwnScreensOnly(publishedScene));
    // The editor could not open the copy.
    if (isTooBigToSend(sceneData)) {
      return NextResponse.json({ error: 'This game is too big to copy.' }, { status: 413 });
    }

    // Create the remixed project (respects tier-based project limits)
    const remixedProject = await createProject(
      remixer.id,
      `${game.title} (Remix)`,
      sceneData
    );

    // Record the fork for attribution (fire-and-forget)
    queryWithResilience(() =>
      getDb()
        .insert(gameForks)
        .values({
          originalGameId: game.id,
          forkedProjectId: remixedProject.id,
          userId: remixer.id,
        })
        .returning()
    ).catch(() => {});

    return NextResponse.json(
      {
        projectId: remixedProject.id,
        name: remixedProject.name,
        // How many of the creator's scripts were disabled on the way in.
        // Non-zero means the remix opens with inert scripts, which the remixer
        // has to re-enable deliberately. Nothing renders this yet — the editor
        // notice is #9462.
        quarantinedScripts: quarantined,
      },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof Error && error.message === 'Project limit exceeded') {
      return redactedJson(
        { error: 'Project limit reached — upgrade your plan to remix more games' },
        { status: 403 }
      );
    }
    captureException(error, { route: '/api/play/[userId]/[slug]/remix' });
    return redactedJson(
      { error: 'Failed to remix game' },
      { status: 500 }
    );
  }
}

// Egress guard (#9736): every response this route returns leaves through the
// one redaction chokepoint. See `src/lib/security/egressGuard.ts`.
export const POST = withEgressGuard(POST_impl);
