/**
 * Commit publication metadata, the immutable Postgres scene snapshot, and tags
 * in one non-interactive SQL statement. Object upload/cleanup is owned by callers.
 */
import { getNeonSql, queryWithResilience } from '@/lib/db/client';
import { lockBlobs, markUnusedBlobs } from '@/lib/projectAssets/store';

/** Validated write input. Database identities are UUIDs; bundleKey carries the separate Clerk-owned R2 key. */
export interface PublicationCommit {
  userId: string;
  projectId: string;
  slug: string;
  title: string;
  description: string | null;
  thumbnail: string | null;
  gameUrl: string;
  /** Zero for a new slug; otherwise the version observed before uploading the candidate. */
  expectedVersion: number;
  bundleKey: string | null;
  sceneData: unknown;
  tags: string[];
  /** The files of the project that the game uses, and the content that they had when it was checked. */
  files: { assetId: string; blobId: string }[];
  /** The content of the game's files until now, read together with `expectedVersion`. */
  previousBlobIds: string[];
}

/** Public response metadata from the committed row; omits the scene snapshot and private R2 key. */
export interface CommittedPublication {
  id: string;
  userId: string;
  projectId: string;
  slug: string;
  title: string;
  description: string | null;
  status: string;
  version: number;
  cdnUrl: string;
  thumbnail: string | null;
}

/**
 * Atomically replace publication metadata, its fallback snapshot, tags and files.
 * An optimistic version guard makes a concurrent loser return no row instead
 * of overwriting the winner or publishing a bundle with the wrong version.
 * This single SQL statement works with neon-http's non-interactive driver.
 *
 * Nothing is written either when one of `files` has gone from the project, or has other
 * content by now: a game is published with all its files or not at all. The locks before
 * the statement keep the content from being deleted while it is linked. The caller deletes
 * `previousBlobIds` with `releaseAssetBlobs` afterwards; what nothing uses is marked here.
 *
 * @param input Validated publication data; userId/projectId are internal database UUIDs. expectedVersion is zero for creation or the observed version for an update.
 * @returns Committed publication metadata, or null when the version, the moderation hold or a missing file prevents a write.
 * @throws On serialization or database failure. The statement is attempted once: a lost response may follow a commit, so callers must reconcile storage references before cleanup.
 */
export async function commitPublication(input: PublicationCommit): Promise<CommittedPublication | null> {
  const query = getNeonSql();
  const files = JSON.stringify(input.files.map(({ assetId, blobId }) => ({ asset_id: assetId, blob_id: blobId })));
  const used = query`
    SELECT pa.asset_id, pa.blob_id, pa.kind, pa.origin
    FROM jsonb_to_recordset(${files}::jsonb) AS file(asset_id uuid, blob_id uuid)
    JOIN project_assets pa ON pa.project_id = ${input.projectId}::uuid
      AND pa.asset_id = file.asset_id AND pa.blob_id = file.blob_id`;
  const [, rows] = await queryWithResilience(() => query.transaction([
    lockBlobs(query, [...input.previousBlobIds, ...input.files.map(({ blobId }) => blobId)]),
    query`
    WITH publication AS (
      INSERT INTO published_games
        (user_id, project_id, slug, title, description, status, version,
         cdn_url, cdn_bundle_key, published_scene_data, thumbnail)
      SELECT ${input.userId}::uuid, ${input.projectId}::uuid, ${input.slug},
        ${input.title}, ${input.description}, 'published'::publish_status,
        ${input.expectedVersion + 1}, ${input.gameUrl}, ${input.bundleKey},
        ${JSON.stringify(input.sceneData)}::jsonb, ${input.thumbnail}
      WHERE NOT EXISTS (
        SELECT 1 FROM published_games
        WHERE user_id = ${input.userId}::uuid
          AND project_id = ${input.projectId}::uuid AND flagged_at IS NOT NULL
      ) AND (
        ${input.expectedVersion} = 0 OR EXISTS (
          SELECT 1 FROM published_games
          WHERE user_id = ${input.userId}::uuid AND slug = ${input.slug}
            AND version = ${input.expectedVersion}
        )
      ) AND (SELECT count(*) FROM (${used}) present) = ${input.files.length}
      ON CONFLICT (user_id, slug) DO UPDATE SET
        project_id = EXCLUDED.project_id, title = EXCLUDED.title,
        description = EXCLUDED.description, status = EXCLUDED.status,
        version = EXCLUDED.version, cdn_url = EXCLUDED.cdn_url,
        cdn_bundle_key = EXCLUDED.cdn_bundle_key,
        published_scene_data = EXCLUDED.published_scene_data,
        thumbnail = EXCLUDED.thumbnail, updated_at = now()
      WHERE published_games.version = ${input.expectedVersion}
        AND published_games.flagged_at IS NULL
      RETURNING *
    ), removed_tags AS (
      DELETE FROM game_tags WHERE game_id IN (SELECT id FROM publication)
      RETURNING id
    ), added_tags AS (
      INSERT INTO game_tags (game_id, tag)
      SELECT publication.id, tag
      FROM publication CROSS JOIN jsonb_array_elements_text(${JSON.stringify(input.tags)}::jsonb) AS tag
      WHERE (SELECT count(*) FROM removed_tags) >= 0
      RETURNING id
    ), removed_files AS (
      DELETE FROM published_game_assets WHERE game_id IN (SELECT id FROM publication)
        AND asset_id NOT IN (SELECT asset_id FROM (${used}) kept)
    ), written_files AS (
      INSERT INTO published_game_assets (game_id, asset_id, blob_id, kind, origin)
      SELECT publication.id, file.asset_id, file.blob_id, file.kind, file.origin
      FROM publication CROSS JOIN (${used}) file
      ON CONFLICT (game_id, asset_id) DO UPDATE SET
        blob_id = EXCLUDED.blob_id, kind = EXCLUDED.kind, origin = EXCLUDED.origin
    )
    SELECT jsonb_build_object(
      'id', id, 'userId', user_id, 'projectId', project_id, 'slug', slug,
      'title', title, 'description', description, 'status', status,
      'version', version, 'cdnUrl', cdn_url, 'thumbnail', thumbnail
    ) AS publication, (SELECT count(*) FROM added_tags) AS tag_count
    FROM publication
  `,
    markUnusedBlobs(query, input.previousBlobIds),
  ]), { maxAttempts: 1 });
  return (rows[0]?.publication as CommittedPublication | undefined) ?? null;
}
