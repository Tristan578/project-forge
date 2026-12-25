import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withApiMiddleware } from '@/lib/api/middleware';
import { getDb, queryWithResilience } from '@/lib/db/client';
import { publishedGames, projects } from '@/lib/db/schema';
import { eq, ne, and, or, isNotNull, inArray, sql } from 'drizzle-orm';
import { moderateContent } from '@/lib/moderation/contentFilter';
import { checkTrademark } from '@/lib/moderation/trademarkFilter';
import { getSceneToPublish, isTooBigToSend } from '@/lib/projects/scenes';
import { PUBLISH_LIMITS, SCENE_LIMITS } from '@/lib/projects/limits';
import { readSceneId, SCENE_ID_KEY, withOwnScreensOnly } from '@/lib/scenes/sceneSetKeys';
import { logger } from '@/lib/logging/logger';
import { extractRequestId } from '@/lib/logging/requestContext';
import { captureException } from '@/lib/monitoring/sentry-server';
import { redactedJson } from '@/lib/api/errors';
import { withEgressGuard } from '@/lib/security/egressGuard';
import { isPublishToR2Enabled } from '@/lib/config/assetStorage';
import {
  writePublishedGameBundle, deletePublishedGameBundle, isPublishedSceneData,
} from '@/lib/storage/publishedGameStorage';
import { commitPublication } from '@/lib/publishing/commitPublication';
import { isFileId } from '@/lib/publishing/sceneFileIds';
import { filesOfGame, type GameFiles } from '@/lib/publishing/gameFiles';
import { releaseAssetBlobs } from '@/lib/projectAssets/store';
import { PROJECT_ASSET_LIMITS } from '@/lib/config/projectAssets';
import { isProjectAssetStorageEnabled } from '@/lib/config/projectAssetStorage';

const publishSchema = z.object({
  projectId: z.string().trim().min(1).max(100),
  title: z.string().trim().min(1).max(200),
  slug: z.string().trim().min(3).max(50),
  description: z.string().trim().max(5000).optional(),
  // thumbnail/tags are intentionally lenient — non-string thumbnails and
  // non-array tags are silently ignored (not rejected) to match legacy behavior.
  thumbnail: z.unknown().optional(),
  // The scene that the thumbnail shows. It is used only for a game made of that scene.
  thumbnailSceneId: z.string().max(64).optional(),
  tags: z.unknown().optional(),
  // The scene that the game consists of. Without it, the project's start scene (#10600).
  sceneId: z.string().max(64).optional(),
  // Files that the scene uses and nobody has stored: the creator has agreed to go without them.
  withoutFiles: z.array(z.string().refine(isFileId)).max(PROJECT_ASSET_LIMITS.filesPerProject).optional(),
});

// projects.id and published_games.project_id are uuid columns, but publishSchema
// accepts any 1-100 char string for projectId (legacy callers). Used to decide
// whether a projectId is safe to compare against a uuid column.
const MB = 1024 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function POST_impl(request: NextRequest) {
  try {
  const requestId = extractRequestId(request.headers);
  const reqLog = logger.child({ requestId, endpoint: 'POST /api/publish' });

  const mid = await withApiMiddleware(request, {
    requireAuth: true,
    rateLimit: true,
    rateLimitConfig: { key: (id) => `publish:${id}`, max: 10, windowSeconds: 60 },
    validate: publishSchema,
  });
  if (mid.error) return mid.error;
  const { user, clerkId } = mid.authContext!;
  const body = mid.body as z.infer<typeof publishSchema>;
  const { projectId, title, slug } = body;
  const description = body.description ?? null;

  const reqLogAuth = reqLog.child({ userId: user.id });

  // Thumbnail is an optional base64 data URL (max 200 KB to prevent abuse).
  // Only safe raster MIME types allowed — SVG excluded to prevent XSS.
  const ALLOWED_THUMBNAIL_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  const thumbnailRaw = body.thumbnail;
  let thumbnail: string | null = null;
  if (typeof thumbnailRaw === 'string' && thumbnailRaw.startsWith('data:image/')) {
    const mimeMatch = thumbnailRaw.match(/^data:(image\/[^;,]+)/);
    const mime = mimeMatch ? mimeMatch[1] : null;
    if (!mime || !ALLOWED_THUMBNAIL_TYPES.includes(mime)) {
      return NextResponse.json(
        { error: `Unsupported thumbnail type. Allowed: ${ALLOWED_THUMBNAIL_TYPES.join(', ')}` },
        { status: 422 },
      );
    }
    const MAX_THUMBNAIL_BYTES = 200 * 1024;
    if (thumbnailRaw.length <= MAX_THUMBNAIL_BYTES) {
      thumbnail = thumbnailRaw;
    }
  }

  // Content moderation check on title and description
  const titleMod = moderateContent(title);
  if (titleMod.severity === 'block') {
    reqLogAuth.warn('Publish blocked: prohibited title content', { slug });
    return NextResponse.json(
      { error: 'Game title contains prohibited content' },
      { status: 422 }
    );
  }
  if (description) {
    const descMod = moderateContent(description);
    if (descMod.severity === 'block') {
      reqLogAuth.warn('Publish blocked: prohibited description content', { slug });
      return NextResponse.json(
        { error: 'Game description contains prohibited content' },
        { status: 422 }
      );
    }
  }

  // Validate slug format
  if (!/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(slug)) {
    return NextResponse.json({ error: 'Invalid slug format' }, { status: 400 });
  }

  // Block reserved words that could collide with platform routes
  const RESERVED_SLUGS = [
    'admin', 'api', 'auth', 'webhook', 'webhooks',
    'play', 'dev', 'login', 'logout', 'signup', 'sign-up', 'sign-in',
    'settings', 'account', 'billing', 'dashboard', 'help', 'support',
    'status', 'health', 'internal', 'system', 'static', 'assets', 'public',
  ];
  if (RESERVED_SLUGS.includes(slug)) {
    return NextResponse.json(
      { error: `Slug "${slug}" is reserved and cannot be used` },
      { status: 400 },
    );
  }

  // Trademark / copyrighted IP check — reject titles and slugs that reference
  // well-known protected gaming IPs (e.g. "Sonic", "Mario") to avoid hosting
  // infringing content and implying SpawnForge endorsement of third-party IP.
  const titleTm = checkTrademark(title);
  if (titleTm.matched) {
    reqLogAuth.warn('Publish blocked: trademarked IP in title', { slug, matches: titleTm.matches });
    return NextResponse.json(
      { error: `Game title appears to reference a protected trademark/IP (${titleTm.matches.join(', ')}). Please choose an original name.` },
      { status: 422 },
    );
  }
  const slugTm = checkTrademark(slug);
  if (slugTm.matched) {
    reqLogAuth.warn('Publish blocked: trademarked IP in slug', { slug, matches: slugTm.matches });
    return NextResponse.json(
      { error: `Game URL slug appears to reference a protected trademark/IP (${slugTm.matches.join(', ')}). Please choose an original slug.` },
      { status: 422 },
    );
  }

  // Check tier publish limits. An unrecognized tier falls back to the free
  // tier's allowance — never to a more generous one.
  //
  // WHICH ROWS OCCUPY A SLOT
  // 'flagged' counts. A moderation hold is not a slot the creator gave up: the
  // game goes back to 'published' the moment an admin approves it or the
  // creator wins an appeal. Counting only 'published' freed the slot while the
  // game was hidden, so a starter-tier creator (limit 1) whose game was
  // auto-hidden could publish a replacement and then be restored to TWO
  // published games, permanently over the limit with no path back under it.
  // 'unpublished' does not count — that one IS the creator's own choice — and
  // 'processing' never has, which this keeps unchanged.
  //
  // The row that owns THIS slug is excluded, because the limit gates how many
  // games exist and not how many times one is updated. Counting the target of a
  // republish against its own republish made the starter tier's single
  // publication un-updatable: every re-POST of the only slug the account owns
  // saw 1 >= 1 and 403'd with a limit error. A row of someone else's with this
  // slug cannot be matched — the user scope below is on the same `and`.
  const maxPublished = PUBLISH_LIMITS[user.tier as keyof typeof PUBLISH_LIMITS] ?? PUBLISH_LIMITS.starter;
  const existingPublished = await queryWithResilience(() => getDb().select({ id: publishedGames.id })
    .from(publishedGames)
    .where(and(
      eq(publishedGames.userId, user.id),
      inArray(publishedGames.status, ['published', 'flagged']),
      ne(publishedGames.slug, slug),
    )));

  if (existingPublished.length >= maxPublished) {
    reqLogAuth.warn('Publish limit reached', { tier: user.tier, maxPublished });
    return NextResponse.json({ error: `Publish limit reached (${maxPublished} for ${user.tier} tier)` }, { status: 403 });
  }

  // Slug availability for this user AND the moderation hold, in one query.
  //
  // THE HOLD IS KEYED ON THE PROJECT, NOT THE SLUG. `uq_published_games_slug`
  // is on (user_id, slug) and nothing is unique on project_id, so a slug-scoped
  // check let the creator of a taken-down game republish the SAME project under
  // a new slug — one API call, a fresh row with status 'published' and
  // flagged_at NULL, and the takedown was undone. The `or` below therefore
  // matches either the row that owns this slug or ANY held row of this
  // creator's for this project.
  //
  // The project arm is only added when projectId is a uuid: published_games
  // .project_id is a uuid column, and comparing it against a free-form string
  // (the schema accepts any 1-100 char string) raises `invalid input syntax for
  // type uuid`. A non-uuid can never be the project_id of an existing row, so
  // skipping the arm cannot let a held row through.
  const projectIdIsUuid = UUID_RE.test(projectId);
  const existingRows = await queryWithResilience(() => getDb().select({
      id: publishedGames.id,
      slug: publishedGames.slug,
      version: publishedGames.version,
      cdnBundleKey: publishedGames.cdnBundleKey,
      // Read with the version, so that both are of the same publication.
      blobIds: sql<string[]>`(SELECT COALESCE(jsonb_agg(blob_id), '[]'::jsonb) FROM published_game_assets
        WHERE game_id = ${publishedGames.id})`,
      flaggedAt: publishedGames.flaggedAt,
    })
    .from(publishedGames)
    .where(and(
      eq(publishedGames.userId, user.id),
      projectIdIsUuid
        ? or(
            eq(publishedGames.slug, slug),
            and(
              eq(publishedGames.projectId, projectId),
              isNotNull(publishedGames.flaggedAt),
            ),
          )
        : eq(publishedGames.slug, slug),
    ))
    // The slug half can match at most one row (unique index). The project half
    // is bounded by how many times this creator has published this project;
    // 50 is a ceiling for a pathological case, and every held row 403s anyway,
    // so a truncated page can only fail closed.
    .limit(50));

  // A game under a moderation hold cannot be republished by its creator
  // (#8354). Without this the auto-hide is trivially bypassable: republish
  // sets status back to 'published' unconditionally, and DELETE /api/publish/[id]
  // (creator unpublish) only moves the row to 'unpublished', so a reported game
  // could be restored in two calls. flaggedAt — not status — is the gate,
  // because it is the one field that survives that round trip; an admin approve
  // and a won appeal both clear it, which is what re-enables republishing.
  const heldRow = existingRows.find((row) => row.flaggedAt !== null);

  // Only rows that actually own this slug drive the republish-vs-create branch
  // below; a held row for a DIFFERENT slug of the same project must 403, never
  // be mistaken for the target publication.
  const existingSlug = existingRows.filter((row) => row.slug === slug);

  if (heldRow) {
    reqLogAuth.warn('Republish blocked by moderation hold', { gameId: heldRow.id });
    return NextResponse.json(
      {
        error:
          'This game is under moderation review and cannot be republished. ' +
          'You can appeal the decision at /api/moderation/appeal.',
        code: 'MODERATION_HOLD',
      },
      { status: 403 },
    );
  }

  // Get project data (verify ownership)
  const [project] = await queryWithResilience(() => getDb().select().from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userId, user.id)))
    .limit(1));
  if (!project) return NextResponse.json({ error: 'Project not found' }, { status: 404 });

  const gameUrl = `/play/${clerkId}/${slug}`;

  const found = await getSceneToPublish(project, body.sceneId);
  if ('problem' in found) {
    return NextResponse.json({
      error: found.problem === 'empty'
        ? 'This scene is empty. Choose another scene, or add something to it and save the project.'
        : 'This scene is not in the cloud yet. Save the project, then publish it.',
      code: 'SCENE_NOT_READY',
    }, { status: 409 });
  }
  const startScene = found.sceneData;
  if (!isPublishedSceneData(startScene)) {
    return NextResponse.json({ error: 'Project has invalid scene data' }, { status: 422 });
  }
  // The other scenes, and the screens that show only there, are not part of this game.
  // What a player or a remixer may not see is left out when the game is read (`sceneForOthers.ts`),
  // because a remix needs more of this copy than a player does.
  const publishedScene = withOwnScreensOnly(startScene);
  if (isTooBigToSend(publishedScene)) {
    return NextResponse.json({
      error: `This scene, with the menus and conversations of the project, is too big for a published game. Together they can have ${SCENE_LIMITS.bytesPerRequest / 1_000_000} MB. `
        + 'Make the scene smaller, remove large terrains and meshes, or shorten its menus and conversations. Then save the project and publish again.',
      code: 'GAME_TOO_BIG',
    }, { status: 413 });
  }
  const previous = existingSlug[0];
  const agreed = new Set((body.withoutFiles ?? []).map((id) => id.toLowerCase()));
  /** Whether the game would be complete, and small enough. */
  const checkFiles = async () => {
    const found = await filesOfGame(projectId, [publishedScene]);
    const missing = found.missing.filter(({ id }) => !agreed.has(id));
    if (missing.length > 0) {
      return { refusal: NextResponse.json({
        error: `This game uses ${missing.length === 1 ? 'a file that is' : `${missing.length} files that are`} not stored with your project, so visitors would not get ${missing.length === 1 ? 'it' : 'them'}. Nothing has been published yet.`,
        code: 'FILES_NOT_STORED',
        missingFiles: missing,
        // Where nothing is stored, importing them again would not help.
        canImport: isProjectAssetStorageEnabled(),
      }, { status: 409 }) };
    }
    if (found.bytes > PROJECT_ASSET_LIMITS.publishedGameBytes) {
      return { refusal: NextResponse.json({
        error: `The files of this game are ${Math.ceil(found.bytes / MB)} MB together, and the most is ${PROJECT_ASSET_LIMITS.publishedGameBytes / MB} MB, because every visitor downloads them. Use smaller files, or fewer.`,
        code: 'GAME_FILES_TOO_BIG',
      }, { status: 413 }) };
    }
    return found;
  };
  let gameFiles = await checkFiles();
  if ('refusal' in gameFiles) return gameFiles.refusal;
  // A picture of another scene would show something that is not published. An editor from before
  // does not say which one it shows: that is the scene to publish only in a project without a list.
  const publishedId = readSceneId(startScene);
  const isOfThisScene = body.thumbnailSceneId === undefined ? project.scenes === null
    : body.thumbnailSceneId === publishedId || (project.scenes === null && publishedId === null);
  if (!isOfThisScene) thumbnail = null;
  if (thumbnail === null && previous && publishedId !== null) {
    // The game keeps the picture that it has of the same scene.
    const [kept] = await queryWithResilience(() => getDb().select({ thumbnail: publishedGames.thumbnail })
      .from(publishedGames)
      .where(and(
        eq(publishedGames.id, previous.id),
        eq(publishedGames.projectId, projectId),
        sql`${publishedGames.publishedSceneData}->>${SCENE_ID_KEY} = ${publishedId}`,
      )));
    thumbnail = kept?.thumbnail ?? null;
  }
  const expectedVersion = previous?.version ?? 0;
  const previousBlobIds = previous?.blobIds ?? [];
  let bundle: { key: string } | null = null;
  if (isPublishToR2Enabled()) {
    try {
      bundle = await writePublishedGameBundle(clerkId, slug, publishedScene, {
        schemaVersion: 1,
        version: expectedVersion + 1,
        publishedAt: new Date().toISOString(),
        slug,
        userId: clerkId,
      });
    } catch (err) {
      captureException(err, { route: '/api/publish', stage: 'r2-bundle-write', slug });
      reqLogAuth.warn('Private snapshot upload failed; retaining Postgres snapshot', { slug });
    }
  }

  // Validate tags — lenient filter: non-array becomes [], non-string entries dropped
  const validTags: string[] = Array.isArray(body.tags)
    ? (body.tags as unknown[])
        .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
        .map((t) => t.trim().toLowerCase().slice(0, 30))
        .slice(0, 5)
    : [];

  let publication;
  try {
    const commit = (files: GameFiles['files']) => commitPublication({
      userId: user.id, projectId, slug, title, description, thumbnail, gameUrl,
      expectedVersion, bundleKey: bundle?.key ?? null, sceneData: publishedScene,
      tags: [...new Set(validTags)], files, previousBlobIds,
    });
    publication = await commit(gameFiles.files);
    if (!publication && gameFiles.files.length > 0) {
      // Perhaps a file was deleted from the project meanwhile, or stored again with other content.
      gameFiles = await checkFiles();
      if ('refusal' in gameFiles) {
        await deletePublishedGameBundle(bundle?.key, clerkId, slug);
        return gameFiles.refusal;
      }
      publication = await commit(gameFiles.files);
    }
  } catch (error) {
    if (bundle) {
      // A lost database response does not prove rollback. Confirm the candidate
      // is unreferenced before deleting it; otherwise leave it for reconciliation.
      try {
        const references = await queryWithResilience(() => getDb()
          .select({ id: publishedGames.id }).from(publishedGames)
          .where(eq(publishedGames.cdnBundleKey, bundle!.key)).limit(1));
        if (references.length === 0) await deletePublishedGameBundle(bundle.key, clerkId, slug);
      } catch (verificationError) {
        captureException(verificationError, {
          route: '/api/publish', stage: 'r2-rollback-check', key: bundle.key,
        });
      }
    }
    throw error;
  }

  if (!publication) {
    await deletePublishedGameBundle(bundle?.key, clerkId, slug);
    return NextResponse.json(
      { error: 'The publication changed while saving. Reload and try again.' },
      { status: 409 },
    );
  }

  // Only a committed winner can delete the previously referenced object.
  await deletePublishedGameBundle(previous?.cdnBundleKey, clerkId, slug);
  await releaseAssetBlobs(previousBlobIds);
  reqLogAuth.info('Game published', { projectId, slug, version: publication.version });
  return NextResponse.json({ publication: { ...publication, url: gameUrl, fileBytes: gameFiles.bytes } });
  } catch (err) {
    captureException(err, { route: '/api/publish', method: 'POST' });
    return redactedJson({ error: 'Failed to publish game' }, { status: 500 });
  }
}

// Egress guard (#9736): every response this route returns leaves through the
// one redaction chokepoint. See `src/lib/security/egressGuard.ts`.
export const POST = withEgressGuard(POST_impl);
