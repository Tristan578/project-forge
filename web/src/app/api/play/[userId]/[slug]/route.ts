import { NextRequest, NextResponse } from 'next/server';
import { getDb, queryWithResilience } from '@/lib/db/client';
import { publishedGames, projects, users } from '@/lib/db/schema';
import { eq, and, sql } from 'drizzle-orm';
import { rateLimitPublicRoute } from '@/lib/rateLimit';
import { captureException } from '@/lib/monitoring/sentry-server';
import { withOwnScreensOnly } from '@/lib/scenes/sceneSetKeys';
import { redactedJson } from '@/lib/api/errors';
import { withEgressGuard } from '@/lib/security/egressGuard';
import { extractRequestId } from '@/lib/logging/requestContext';
import { toPlayerGameUi } from '@/lib/play/playerGameUi';
import { arePublishedScriptsOn } from '@/lib/play/publishedScripts';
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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The parts of a scene file that the player's engine reads (`SceneFile` in
 * engine/src/core/scene_file.rs; `route.test.ts` compares the two). A list of what
 * to send, not of what to remove, because the editor keeps its own data in the
 * same object: the prefab library, the music arrangement, and whatever is added
 * next. Add a key here when the player starts to use it. The menus and HUDs have rules of
 * their own (`playerGameUi.ts`).
 * `tilesets` is here for #10566, which adds it to the scene file.
 *
 * The list covers top-level keys only. A new field INSIDE an entity or a tileset is
 * sent, so check it for file names and prompts in `toPlayerScene`.
 */
const PLAYER_SCENE_KEYS = [
  'formatVersion', 'metadata', 'environment', 'ambientLight', 'inputBindings', 'postProcessing',
  'quality', 'audioBuses', 'entities', 'customWgslSource', 'tilesets',
] as const;

/**
 * The scene as a stranger may see it. It leaves out the `assets` list, which holds
 * the names of the files the creator uploaded and the prompts they typed; the
 * engine reads a scene without it as one with an empty list. An imported model
 * repeats its file name in `assetRef.assetName`. The engine requires that key and
 * finds the asset by its id, so the name is emptied, not removed. A tileset's
 * optional name, which starts as the image's file name, only labels editor panels.
 *
 * What stays, because the game itself uses it: entity names, which start as the file
 * name, and the ids of generated sounds, which start with part of the prompt.
 */
function toPlayerScene(sceneData: Record<string, unknown>): Record<string, unknown> {
  const scene = Object.fromEntries(
    PLAYER_SCENE_KEYS.filter((key) => Object.hasOwn(sceneData, key)).map((key) => [key, sceneData[key]]),
  );
  if (isRecord(scene.tilesets)) {
    scene.tilesets = Object.fromEntries(Object.entries(scene.tilesets).map(([id, tileset]) => {
      if (!isRecord(tileset)) return [id, tileset];
      const { name: _name, ...rest } = tileset;
      return [id, rest];
    }));
  }
  if (!Array.isArray(scene.entities)) return scene;
  return {
    ...scene,
    entities: scene.entities.map((entity: unknown) =>
      (isRecord(entity) && isRecord(entity.assetRef)
        ? { ...entity, assetRef: { ...entity.assetRef, assetName: '' } }
        : entity)),
  };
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
  // Per address, which a whole school or office can share.
  const limited = await rateLimitPublicRoute(req, 'play-game', 300, 5 * 60 * 1000);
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
          eq(publishedGames.slug, slug),
          // Here too, so that a hidden game's scene is not read: the extra time
          // would tell it apart from a missing one.
          eq(publishedGames.status, 'published'),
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
      sceneData = withOwnScreensOnly(project.sceneData);
    }

    // Increment play count (fire-and-forget)
    queryWithResilience(() => getDb().update(publishedGames)
      .set({ playCount: sql`${publishedGames.playCount} + 1` })
      .where(eq(publishedGames.id, game.id)))
      .then(() => {})
      .catch(() => {});

    const areScriptsOn = await arePublishedScriptsOn();
    const { keys, isMissing } = toPlayerGameUi(sceneData, areScriptsOn);
    const response = NextResponse.json({
      game: {
        id: game.id,
        title: game.title,
        description: game.description,
        slug: game.slug,
        version: game.version,
        // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank stored displayName is unset, same as absent; falls back to a display placeholder
        creatorName: user.displayName || 'Unknown Creator',
        sceneData: { ...toPlayerScene(sceneData), ...keys },
        // Only the player on an origin of its own runs them. The page itself never does.
        scripts: areScriptsOn,
        // Menus, HUDs or conversations that this answer leaves out.
        missing: isMissing,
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
