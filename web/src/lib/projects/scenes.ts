/**
 * The scenes of a project in the database (#10600). The open scene is in `projects.scene_data`,
 * the others are in `project_scenes`, and `projects.scenes` lists them all.
 * See `specs/2026-12-23-project-scenes-in-the-cloud.md`.
 */

import { and, eq, inArray } from 'drizzle-orm';
import { getDb, getNeonSql, queryWithResilience } from '../db/client';
import { projects, projectScenes, type Project } from '../db/schema';
import { DIALOGUE_SCENE_KEY, GAME_UI_SCENE_KEY, readSceneId, SCENE_ID_KEY } from '../scenes/sceneSetKeys';
import { readSceneList, type SceneItem } from './sceneList';

/** How long content stays that no list names: a save may still be sending the list for it. */
const UNLISTED_FOR = '1 day';

/**
 * Store the content of one scene. It is not part of the project until a save lists it.
 * @returns `false` when this person has no such project.
 */
export async function storeSceneVersion(userId: string, projectId: string, version: string, data: unknown): Promise<boolean> {
  const sql = getNeonSql();
  const rows = await queryWithResilience(() => sql`
    INSERT INTO project_scenes (project_id, version, data)
    SELECT id, ${version}, ${JSON.stringify(data)}::jsonb FROM projects
    WHERE id = ${projectId}::uuid AND user_id = ${userId}::uuid
    ON CONFLICT (project_id, version) DO UPDATE SET stored_at = now()
    RETURNING version`);
  return rows.length > 0;
}

/** The content of one scene, or `null` when this person has no such project or version. */
export async function getSceneVersion(userId: string, projectId: string, version: string): Promise<{ data: unknown } | null> {
  const rows = await queryWithResilience(() => getDb()
    .select({ data: projectScenes.data })
    .from(projectScenes)
    .innerJoin(projects, eq(projects.id, projectScenes.projectId))
    .where(and(eq(projects.id, projectId), eq(projects.userId, userId), eq(projectScenes.version, version)))
    .limit(1));
  return rows[0] ?? null;
}

export interface ProjectSave {
  name?: string | undefined;
  thumbnail?: string | null | undefined;
  entityCount?: number | undefined;
  /** The open scene. */
  sceneData: Record<string, unknown>;
  /** The `saveRevision` that the editor opened or last saved. */
  baseRevision: number;
  saveId: string;
  /** All scenes. Left out by an editor that could not load them: then the stored list stays. */
  scenes?: SceneItem[] | undefined;
}

export type ProjectSaveResult =
  | { status: 'saved'; saveRevision: number; updatedAt: Date }
  | { status: 'not_found' }
  /** The project was saved by someone else since. `saveId` is that save's, if it has one. */
  | { status: 'conflict'; saveRevision: number; saveId: string | null }
  /** Content of these versions has to be sent first. None: it has arrived in the meantime. */
  | { status: 'missing'; versions: string[] }
  /** The list was left out, and another scene is open than the stored list says. */
  | { status: 'list_required' };

/**
 * Replace the open scene and the list of scenes together, or change nothing. One statement,
 * so two saves of one base can never both succeed.
 */
export async function saveProject(userId: string, projectId: string, save: ProjectSave): Promise<ProjectSaveResult> {
  const sql = getNeonSql();
  const versions = JSON.stringify([...new Set((save.scenes ?? []).flatMap(({ version }) => version ?? []))]);
  const list = save.scenes === undefined ? null : JSON.stringify({ saveId: save.saveId, items: save.scenes });
  const openId = readSceneId(save.sceneData);
  const saved = await queryWithResilience(() => sql`
    WITH saved AS (
      UPDATE projects SET
        name = COALESCE(${save.name ?? null}::text, name),
        thumbnail = CASE WHEN ${save.thumbnail !== undefined}::boolean THEN ${save.thumbnail ?? null}::text ELSE thumbnail END,
        entity_count = COALESCE(${save.entityCount ?? null}::integer, entity_count),
        scene_data = ${JSON.stringify(save.sceneData)}::jsonb,
        scenes = COALESCE(${list}::jsonb, scenes || jsonb_build_object('saveId', ${save.saveId}::text)),
        save_revision = save_revision + 1,
        updated_at = now()
      WHERE id = ${projectId}::uuid AND user_id = ${userId}::uuid
        AND save_revision = ${save.baseRevision}::integer
        AND (${list}::jsonb IS NOT NULL OR scenes IS NULL OR scene_data->>${SCENE_ID_KEY} = ${openId}::text)
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(${versions}::jsonb) AS wanted(version)
          WHERE NOT EXISTS (
            SELECT 1 FROM project_scenes s WHERE s.project_id = ${projectId}::uuid AND s.version = wanted.version))
      RETURNING id, save_revision, updated_at
    ), cleaned AS (
      DELETE FROM project_scenes
      WHERE ${list}::jsonb IS NOT NULL
        AND project_id IN (SELECT id FROM saved)
        AND stored_at < now() - ${UNLISTED_FOR}::interval
        AND version NOT IN (SELECT jsonb_array_elements_text(${versions}::jsonb))
    )
    SELECT save_revision, updated_at FROM saved`);
  if (saved[0]) return { status: 'saved', saveRevision: Number(saved[0].save_revision), updatedAt: new Date(saved[0].updated_at as string) };

  const [state] = await queryWithResilience(() => sql`
    SELECT save_revision, updated_at, scenes->>'saveId' AS save_id,
      (scenes IS NOT NULL AND scene_data->>${SCENE_ID_KEY} IS DISTINCT FROM ${openId}::text) AS other_scene,
      ARRAY(
        SELECT wanted.version FROM jsonb_array_elements_text(${versions}::jsonb) AS wanted(version)
        WHERE NOT EXISTS (
          SELECT 1 FROM project_scenes s WHERE s.project_id = projects.id AND s.version = wanted.version)) AS missing
    FROM projects WHERE id = ${projectId}::uuid AND user_id = ${userId}::uuid`);
  if (!state) return { status: 'not_found' };
  const saveRevision = Number(state.save_revision);
  if (saveRevision !== save.baseRevision) {
    // The database can have finished a save whose answer was lost, and the statement was tried again.
    if (state.save_id === save.saveId) return { status: 'saved', saveRevision, updatedAt: new Date(state.updated_at as string) };
    return { status: 'conflict', saveRevision, saveId: state.save_id as string | null };
  }
  const missing = state.missing as string[];
  if (missing.length > 0) return { status: 'missing', versions: missing };
  if (list === null && state.other_scene) return { status: 'list_required' };
  // The content arrived between the two statements. The same save will work now.
  return { status: 'missing', versions: [] };
}

export interface SceneContent { id: string; name: string; isStart: boolean; version: string | null; data: unknown }

/** All scenes of a project with their content. The open one is `sceneData` itself. */
export async function getSceneContents(project: Pick<Project, 'id' | 'sceneData' | 'scenes'>): Promise<SceneContent[]> {
  const items = readSceneList(project.scenes)?.items ?? [];
  const versions = items.flatMap(({ version }) => version ?? []);
  const rows = versions.length === 0 ? [] : await queryWithResilience(() => getDb()
    .select({ version: projectScenes.version, data: projectScenes.data })
    .from(projectScenes)
    .where(and(eq(projectScenes.projectId, project.id), inArray(projectScenes.version, versions))));
  const data = new Map(rows.map((row) => [row.version, row.data]));
  const openId = readSceneId(project.sceneData);
  return items.map((item) => ({
    ...item, data: item.id === openId ? project.sceneData : item.version === null ? null : data.get(item.version) ?? null,
  }));
}

/**
 * The scene that a published game consists of: the start scene, as a complete file. The open
 * scene for a project that has no list, and for one whose start scene is still empty.
 */
export async function getSceneToPublish(project: Pick<Project, 'id' | 'sceneData' | 'scenes'>): Promise<unknown> {
  const start = readSceneList(project.scenes)?.items.find(({ isStart }) => isStart);
  if (!start || start.version === null || start.id === readSceneId(project.sceneData)) return project.sceneData;
  const rows = await queryWithResilience(() => getDb()
    .select({ data: projectScenes.data })
    .from(projectScenes)
    .where(and(eq(projectScenes.projectId, project.id), eq(projectScenes.version, start.version!)))
    .limit(1));
  if (!rows[0]) throw new Error('The start scene of the project is not stored');
  const { [GAME_UI_SCENE_KEY]: gameUi, [DIALOGUE_SCENE_KEY]: dialogue } = project.sceneData as Record<string, unknown>;
  return {
    ...(rows[0].data as object),
    ...(gameUi === undefined ? {} : { [GAME_UI_SCENE_KEY]: gameUi }),
    ...(dialogue === undefined ? {} : { [DIALOGUE_SCENE_KEY]: dialogue }),
    [SCENE_ID_KEY]: start.id,
  };
}

/** A response is limited to 4.5 MB, and the rest of a person's data has to fit, too. */
const MAX_EXPORT_BYTES = 3_500_000;

/**
 * The scenes of all projects of a person, by project, for the export of their data. When they
 * do not fit into one response, each has the address to download it from instead.
 */
export async function exportScenes(userId: string): Promise<Map<string, { sceneData: unknown; scenes: unknown[] }>> {
  const sql = getNeonSql();
  const [size] = await queryWithResilience(() => sql`
    SELECT (SELECT COALESCE(sum(octet_length(scene_data::text)), 0) FROM projects WHERE user_id = ${userId}::uuid)
      + (SELECT COALESCE(sum(octet_length(s.data::text)), 0) FROM project_scenes s
         JOIN projects p ON p.id = s.project_id WHERE p.user_id = ${userId}::uuid) AS bytes`);
  const result = new Map<string, { sceneData: unknown; scenes: unknown[] }>();
  if (Number(size.bytes) <= MAX_EXPORT_BYTES) {
    const own = await queryWithResilience(() => getDb()
      .select({ id: projects.id, sceneData: projects.sceneData, scenes: projects.scenes })
      .from(projects).where(eq(projects.userId, userId)));
    for (const project of own) {
      // The open scene is there once, as `sceneData`.
      const scenes = (await getSceneContents(project)).map(({ id, name, isStart, data }) => (
        data === project.sceneData ? { id, name, isStart, open: true } : { id, name, isStart, data }));
      result.set(project.id, { sceneData: project.sceneData, scenes });
    }
    return result;
  }
  const own = await queryWithResilience(() => getDb()
    .select({ id: projects.id, scenes: projects.scenes }).from(projects).where(eq(projects.userId, userId)));
  for (const { id: projectId, scenes } of own) {
    result.set(projectId, {
      sceneData: { download: `/api/projects/${projectId}` },
      scenes: (readSceneList(scenes)?.items ?? []).map(({ id, name, isStart, version }) => ({
        id, name, isStart, ...(version === null ? {} : { download: `/api/projects/${projectId}/scenes/${version}` }),
      })),
    });
  }
  return result;
}
