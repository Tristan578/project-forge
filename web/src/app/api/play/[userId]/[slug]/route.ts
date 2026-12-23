import { NextRequest, NextResponse } from 'next/server';
import { getDb, queryWithResilience } from '@/lib/db/client';
import { publishedGames, projects, users } from '@/lib/db/schema';
import { eq, and, sql } from 'drizzle-orm';
import { rateLimitPublicRoute } from '@/lib/rateLimit';
import { captureException } from '@/lib/monitoring/sentry-server';
import { redactedJson } from '@/lib/api/errors';
import { withEgressGuard } from '@/lib/security/egressGuard';
import { extractRequestId } from '@/lib/logging/requestContext';
import { isPublishToR2Enabled } from '@/lib/config/assetStorage';
import { readPublishedGameBundle, isPublishedSceneData } from '@/lib/storage/publishedGameStorage';

export const dynamic = 'force-dynamic';

/** Characters no published slug or Clerk id holds; Postgres refuses NUL outright. */
const UNSAFE_SEGMENT = /[/\\%\p{Cc}]/u;

/**
 * The one answer for every game a visitor may not play: absent, unpublished,
 * held by moderation or without data. The route is open to anyone, so a
 * different message would confirm that a hidden game exists at that address.
 * Not stored, because the game may be published a moment later.
 */
function gameNotFound(): NextResponse {
  return NextResponse.json(
    { error: 'Game not found' },
    { status: 404, headers: { 'Cache-Control': 'private, no-store' } },
  );
}

/**
 * The scene without its asset list. That list is the editor's record of where
 * each asset came from (`AssetSource` in engine/src/core/asset_manager.rs): the
 * names of the files the creator uploaded and the prompts they typed. Entities
 * refer to assets by their own `assetRef`, and the engine reads a scene with no
 * `assets` key as one with an empty list, so the game loads the same.
 */
function withoutAssetList(sceneData: Record<string, unknown>): Record<string, unknown> {
  const { assets: _assets, ...scene } = sceneData;
  return scene;
}

/**
 * GET /api/play/[userId]/[slug]
 * Public route -- fetches published game data for the player page.
 * No authentication required (anyone with the link can play), which the proxy
 * allows for this path only: see `buildPublicRoutes()` in `src/proxy.ts`.
 */
async function GET_impl(
  req: NextRequest,
  { params }: { params: Promise<{ userId: string; slug: string }> }
) {
  const limited = await rateLimitPublicRoute(req, 'play-game', 60, 5 * 60 * 1000);
  if (limited) return limited;

  try {
    const requestId = extractRequestId(req.headers);
    const { userId: clerkId, slug } = await params;
    if (UNSAFE_SEGMENT.test(clerkId) || UNSAFE_SEGMENT.test(slug)) return gameNotFound();

    // Look up the user by their Clerk ID
    const [user] = await queryWithResilience(() => getDb()
      .select({ id: users.id, displayName: users.displayName })
      .from(users)
      .where(eq(users.clerkId, clerkId))
      .limit(1));

    if (!user) return gameNotFound();

    // Look up the published game by user ID + slug
    const [game] = await queryWithResilience(() => getDb()
      .select()
      .from(publishedGames)
      .where(
        and(
          eq(publishedGames.userId, user.id),
          eq(publishedGames.slug, slug)
        )
      )
      .limit(1));

    if (!game || game.status !== 'published') return gameNotFound();

    // The gated API reads the private immutable object. The identical Postgres
    // snapshot is the fallback; legacy rows still use their project until republished.
    let sceneData: Record<string, unknown> | undefined;

    if (game.cdnBundleKey && isPublishToR2Enabled()) {
      try {
        const bundle = await readPublishedGameBundle(game.cdnBundleKey, clerkId, slug, game.version);
        sceneData = bundle.sceneData;
      } catch (err) {
        captureException(err, {
          route: '/api/play/[userId]/[slug]',
          stage: 'r2-bundle-read',
          requestId,
          userId: clerkId,
          slug,
        });
      }
    }

    if (!sceneData && game.publishedSceneData != null) {
      if (!isPublishedSceneData(game.publishedSceneData)) {
        throw new Error('Invalid publication snapshot');
      }
      sceneData = game.publishedSceneData;
    } else if (!sceneData) {
      // Legacy publications have no snapshot until their next publish.
      const [project] = await queryWithResilience(() => getDb()
        .select({ sceneData: projects.sceneData })
        .from(projects)
        .where(eq(projects.id, game.projectId))
        .limit(1));

      if (!project) return gameNotFound();
      if (!isPublishedSceneData(project.sceneData)) {
        throw new Error('Invalid project scene data');
      }
      sceneData = project.sceneData;
    }

    // Increment play count (fire-and-forget)
    queryWithResilience(() => getDb().update(publishedGames)
      .set({ playCount: sql`${publishedGames.playCount} + 1` })
      .where(eq(publishedGames.id, game.id)))
      .then(() => {})
      .catch(() => {});

    const response = NextResponse.json({
      game: {
        id: game.id,
        title: game.title,
        description: game.description,
        slug: game.slug,
        version: game.version,
        // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank stored displayName is unset, same as absent; falls back to a display placeholder
        creatorName: user.displayName || 'Unknown Creator',
        sceneData: withoutAssetList(sceneData),
      },
    });
    // Every load must recheck publication/moderation status before exposing data.
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  } catch (error) {
    captureException(error, { route: '/api/play/[userId]/[slug]' });
    return redactedJson(
      { error: 'Failed to load game' },
      { status: 500 }
    );
  }
}

// Egress guard (#9736): every response this route returns leaves through the
// one redaction chokepoint. See `src/lib/security/egressGuard.ts`.
export const GET = withEgressGuard(GET_impl);
