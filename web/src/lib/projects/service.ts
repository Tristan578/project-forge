/**
 * Cloud project CRUD — create, read, update, delete projects in the database.
 * Enforces per-tier project limits defined in `limits.ts`.
 */

import { eq, and, desc, count, isNull, sql } from 'drizzle-orm';
import { getDb, getNeonSql, queryWithResilience } from '../db/client';
import { deleteWithFiles, emptyUploadObjects, markBlobsOfProjects, releaseAssetBlobs } from '../projectAssets/store';
import { deletePublishedGameBundle } from '../storage/publishedGameStorage';
import { projects, users, type Project } from '../db/schema';
import { PROJECT_LIMITS } from './limits';

/**
 * List all projects for a user, ordered by last updated.
 */
export async function listProjects(userId: string) {
  return queryWithResilience(() =>
    getDb()
      .select({
        id: projects.id,
        name: projects.name,
        thumbnail: projects.thumbnail,
        entityCount: projects.entityCount,
        updatedAt: projects.updatedAt,
      })
      .from(projects)
      .where(eq(projects.userId, userId))
      .orderBy(desc(projects.updatedAt))
  );
}

/**
 * Get a single project by ID. Returns null if not found or user doesn't own it.
 */
export async function getProject(userId: string, projectId: string): Promise<Project | null> {
  const result = await queryWithResilience(() =>
    getDb()
      .select()
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.userId, userId)))
      .limit(1)
  );

  return result[0] ?? null;
}

/**
 * Create a new project. Enforces tier-based project count limits.
 * @throws Error if project limit exceeded
 */
export async function createProject(
  userId: string,
  name: string,
  sceneData: unknown
): Promise<Project> {
  // Get user's tier
  const userResult = await queryWithResilience(() =>
    getDb().select({ tier: users.tier }).from(users).where(eq(users.id, userId)).limit(1)
  );
  if (!userResult[0]) {
    throw new Error('User not found');
  }
  const tier = userResult[0].tier;

  // Check project count limit
  const projectCount = await getProjectCount(userId);
  const limit = PROJECT_LIMITS[tier as keyof typeof PROJECT_LIMITS];
  if (projectCount >= limit) {
    const error = new Error('Project limit exceeded') as Error & { limit?: number };
    error.limit = limit;
    throw error;
  }

  // Create project
  const result = await queryWithResilience(() =>
    getDb()
      .insert(projects)
      .values({
        userId,
        name,
        sceneData,
        entityCount: 0,
        formatVersion: 1,
      })
      .returning()
  );

  return result[0];
}

/**
 * Update an existing project. Only updates provided fields.
 *
 * With `sceneData` this is the save of an older editor, which knows neither the list of scenes
 * nor that someone else may have saved. It is refused once the project has a list (#10600);
 * `saveProject` in `./scenes` is the save of today's editor.
 * @returns `null` if there is no such project, or if that save is refused.
 */
export async function updateProject(
  userId: string,
  projectId: string,
  updates: {
    name?: string;
    sceneData?: unknown;
    thumbnail?: string | null;
    entityCount?: number;
  }
): Promise<Project | null> {
  const now = new Date();
  const result = await queryWithResilience(() =>
    getDb()
      .update(projects)
      .set({
        ...updates,
        // A rename is no save of scenes. `savedAt` goes along, or it would look like one by a server
        // that does not know the list. Once it has fallen behind, it stays so.
        ...(updates.sceneData !== undefined ? { saveRevision: sql`${projects.saveRevision} + 1` } : {
          scenes: sql`CASE WHEN (${projects.scenes}->>'savedAt')::bigint = floor(extract(epoch FROM ${projects.updatedAt}) * 1000)::bigint
            THEN ${projects.scenes} || jsonb_build_object('savedAt', ${now.getTime()}::bigint) ELSE ${projects.scenes} END`,
        }),
        updatedAt: now,
      })
      .where(and(
        eq(projects.id, projectId), eq(projects.userId, userId),
        updates.sceneData === undefined ? undefined : isNull(projects.scenes),
      ))
      .returning()
  );

  return result[0] ?? null;
}

/**
 * `published`: people can play the project's game, and `deletePublished` was not given.
 * `held`: a game of the project is held by moderation. Deleting it would also delete the
 * reports, so nothing the person agrees to changes this.
 */
export type DeleteProjectResult = 'deleted' | 'not_found' | 'published' | 'held';

/**
 * Delete a project, its stored files, and every game published from it.
 * @param options.deletePublished Go ahead even if a game is public. Without it, such a
 *   project is left as it is, so that the person can be asked first.
 */
export async function deleteProject(
  userId: string,
  projectId: string,
  options: { deletePublished?: boolean } = {},
): Promise<DeleteProjectResult> {
  const sql = getNeonSql();
  const force = options.deletePublished === true;
  // The same condition guards every statement: this person's project, no held game, and no
  // public one unless they agreed. FOR UPDATE keeps a game from being published, reported
  // or taken down in between.
  const target = sql`
    SELECT p.id FROM projects p
    WHERE p.id = ${projectId}::uuid AND p.user_id = ${userId}::uuid
      AND NOT EXISTS (SELECT 1 FROM published_games g WHERE g.project_id = p.id AND g.flagged_at IS NOT NULL)
      AND (${force}::boolean OR NOT EXISTS (
        SELECT 1 FROM published_games g WHERE g.project_id = p.id AND g.status IN ('published', 'processing')))`;
  const games = sql`SELECT id FROM published_games WHERE project_id IN (${target})`;
  const blobs = markBlobsOfProjects(sql, target);
  const blobIds = sql`SELECT blob_id FROM project_assets WHERE project_id IN (${target})`;
  const uploadIds = sql`SELECT id FROM asset_uploads WHERE project_id IN (${target})`;
  const [, ...results] = await deleteWithFiles(sql, [
    blobs.lock,
    sql`SELECT id FROM projects WHERE id = ${projectId}::uuid AND user_id = ${userId}::uuid FOR UPDATE`,
    sql`
      SELECT flagged_at IS NOT NULL AS held FROM published_games
      WHERE project_id = ${projectId}::uuid AND user_id = ${userId}::uuid ORDER BY id FOR UPDATE`,
    blobIds,
    uploadIds,
    blobs.mark,
    // None of these cascades from published_games or projects.
    sql`DELETE FROM game_ratings WHERE game_id IN (${games})`,
    sql`DELETE FROM game_comments WHERE game_id IN (${games})`,
    sql`DELETE FROM game_likes WHERE game_id IN (${games})`,
    sql`DELETE FROM game_tags WHERE game_id IN (${games})`,
    sql`DELETE FROM game_reports WHERE game_id IN (${games})`,
    sql`DELETE FROM featured_games WHERE game_id IN (${games})`,
    sql`DELETE FROM game_forks WHERE original_game_id IN (${games}) OR forked_project_id IN (${target})`,
    // Kept: an unfinished job may still have tokens to give back.
    sql`UPDATE generation_jobs SET project_id = NULL WHERE project_id IN (${target})`,
    // By id, because the condition above looks at the rows that this removes.
    sql`
      WITH target AS (${target})
      DELETE FROM published_games WHERE project_id IN (SELECT id FROM target)
      RETURNING cdn_bundle_key, slug, (SELECT clerk_id FROM users WHERE id = ${userId}::uuid) AS clerk_id`,
    sql`DELETE FROM projects WHERE id IN (${target}) RETURNING id`,
  ], [blobs.lock, blobs.mark, blobIds, uploadIds]);
  if (results[0].length === 0) return 'not_found';
  if (results.at(-1)!.length === 0) return results[1].some((game) => game.held) ? 'held' : 'published';

  // Storage last: if it fails, the project is gone all the same, and what is left is
  // marked for a later attempt.
  await releaseAssetBlobs([...new Set(results[2].map((row) => row.blob_id as string))]);
  await emptyUploadObjects(results[3].map((row) => row.id as string));
  for (const game of results.at(-2)!) {
    await deletePublishedGameBundle(game.cdn_bundle_key as string | null, game.clerk_id as string, game.slug as string);
  }
  return 'deleted';
}

/**
 * Get the count of projects for a user.
 */
export async function getProjectCount(userId: string): Promise<number> {
  const result = await queryWithResilience(() =>
    getDb()
      .select({ count: count() })
      .from(projects)
      .where(eq(projects.userId, userId))
  );

  return result[0]?.count ?? 0;
}
