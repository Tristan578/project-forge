/**
 * Cloud project CRUD — create, read, update, delete projects in the database.
 * Enforces per-tier project limits defined in `limits.ts`.
 */

import { eq, and, desc, count, isNull, sql } from 'drizzle-orm';
import { getDb, queryWithResilience } from '../db/client';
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
 * Delete a project. Returns true if deleted, false if not found.
 */
export async function deleteProject(userId: string, projectId: string): Promise<boolean> {
  const result = await queryWithResilience(() =>
    getDb()
      .delete(projects)
      .where(and(eq(projects.id, projectId), eq(projects.userId, userId)))
      .returning()
  );

  return result.length > 0;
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
