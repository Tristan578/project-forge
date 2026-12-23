/**
 * The scenes of a project in the database (#10600). The open scene is in `projects.scene_data`,
 * the others are in `project_scenes`, and `projects.scenes` lists them all.
 * See `specs/2026-12-23-project-scenes-in-the-cloud.md`.
 */

import { and, eq } from 'drizzle-orm';
import { getDb, getNeonSql, queryWithResilience } from '../db/client';
import { projects, projectScenes, type Project } from '../db/schema';
import { DIALOGUE_SCENE_KEY, GAME_UI_SCENE_KEY, readSceneId, SCENE_ID_KEY } from '../scenes/sceneSetKeys';
import { SCENE_LIMITS } from './limits';
import { readSceneList, type SceneItem } from './sceneList';

/** How long content stays that no list names: a save may still be sending the list for it. */
const UNLISTED_FOR = '1 day';
/** The same when the project is full. A save takes minutes at most. */
const UNLISTED_WHEN_FULL = '1 hour';
/** Each row counts at least this much, so that tiny ones cannot be stored without end. */
const MIN_ROW_BYTES = 1000;

const byteLength = (json: string) => new TextEncoder().encode(json).length;

/**
 * Store the content of one scene. It is not part of the project until a save lists it.
 * @returns `not_found` when this person has no such project, whether or not someone else has.
 */
export async function storeSceneVersion(
  userId: string, projectId: string, version: string, data: unknown,
): Promise<'stored' | 'not_found' | 'project_full'> {
  const sql = getNeonSql();
  const json = JSON.stringify(data);
  const bytes = byteLength(json);
  const used = sql`(SELECT COALESCE(sum(GREATEST(byte_size, ${MIN_ROW_BYTES}::integer)), 0) FROM project_scenes WHERE project_id = ${projectId}::uuid)`;
  const added = Math.max(bytes, MIN_ROW_BYTES);
  const results = await queryWithResilience(() => sql.transaction([
    // Uploads for one project wait for each other here, so each counts what the last one stored.
    sql`SELECT id FROM projects WHERE id = ${projectId}::uuid AND user_id = ${userId}::uuid FOR UPDATE`,
    sql`
      DELETE FROM project_scenes s USING projects p
      WHERE p.id = ${projectId}::uuid AND p.user_id = ${userId}::uuid AND s.project_id = p.id
        AND ${used} + ${added}::integer > ${SCENE_LIMITS.bytesStored}::integer
        AND s.stored_at < now() - ${UNLISTED_WHEN_FULL}::interval
        AND s.version NOT IN (
          SELECT item->>'version' FROM jsonb_array_elements(COALESCE(p.scenes->'items', '[]'::jsonb)) AS item WHERE item->>'version' IS NOT NULL)`,
    sql`
      UPDATE project_scenes s SET stored_at = now() FROM projects p
      WHERE p.id = ${projectId}::uuid AND p.user_id = ${userId}::uuid AND s.project_id = p.id AND s.version = ${version}
      RETURNING s.version`,
    sql`
      INSERT INTO project_scenes (project_id, version, data, byte_size)
      SELECT id, ${version}, ${json}::jsonb, ${bytes}::integer FROM projects
      WHERE id = ${projectId}::uuid AND user_id = ${userId}::uuid
        AND ${used} + ${added}::integer <= ${SCENE_LIMITS.bytesStored}::integer
      ON CONFLICT (project_id, version) DO NOTHING
      RETURNING version`,
  ]));
  if (results[0].length === 0) return 'not_found';
  return results[2].length > 0 || results[3].length > 0 ? 'stored' : 'project_full';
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
  /** The listed scenes together are bigger than a browser can hold. */
  | { status: 'too_big' }
  /** The list was left out, and another scene is open than the stored list says. */
  | { status: 'list_required' };

/**
 * Replace the open scene and the list of scenes together, or change nothing. One statement,
 * so two saves of one base can never both succeed.
 */
export async function saveProject(userId: string, projectId: string, save: ProjectSave): Promise<ProjectSaveResult> {
  const sql = getNeonSql();
  // One for each scene that is listed, because a version can be listed many times.
  const listed = JSON.stringify((save.scenes ?? []).flatMap(({ version }) => version ?? []));
  const versions = JSON.stringify([...new Set(JSON.parse(listed) as string[])]);
  const list = save.scenes === undefined ? null : JSON.stringify({ saveId: save.saveId, items: save.scenes });
  const openId = readSceneId(save.sceneData);
  const listedBytes = sql`(
    SELECT COALESCE(sum(s.byte_size), 0) FROM jsonb_array_elements_text(${listed}::jsonb) AS wanted(version)
    JOIN project_scenes s ON s.project_id = ${projectId}::uuid AND s.version = wanted.version)`;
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
        AND ${listedBytes} <= ${SCENE_LIMITS.bytesListed}::integer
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
          SELECT 1 FROM project_scenes s WHERE s.project_id = projects.id AND s.version = wanted.version)) AS missing,
      ${listedBytes} > ${SCENE_LIMITS.bytesListed}::integer AS too_big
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
  if (state.too_big) return { status: 'too_big' };
  if (list === null && state.other_scene) return { status: 'list_required' };
  // The content arrived between the two statements. The same save will work now.
  return { status: 'missing', versions: [] };
}

/** What `getSceneToPublish` found instead of a scene. */
export type PublishProblem = 'not_saved' | 'empty';

/**
 * The scene that a published game consists of, as a complete file: the one that is asked for,
 * or else the start scene. For a project that has no list yet, the open scene.
 */
export async function getSceneToPublish(
  project: Pick<Project, 'id' | 'sceneData' | 'scenes'>, sceneId?: string,
): Promise<{ sceneData: unknown } | { problem: PublishProblem }> {
  const openId = readSceneId(project.sceneData);
  const items = readSceneList(project.scenes)?.items;
  if (!items) return sceneId === undefined || sceneId === openId ? { sceneData: project.sceneData } : { problem: 'not_saved' };
  const wanted = items.find(({ id, isStart }) => (sceneId === undefined ? isStart : id === sceneId));
  if (!wanted) return { problem: 'not_saved' };
  if (wanted.id === openId) return { sceneData: project.sceneData };
  if (wanted.version === null) return { problem: 'empty' };
  const { version } = wanted;
  const rows = await queryWithResilience(() => getDb()
    .select({ data: projectScenes.data })
    .from(projectScenes)
    .where(and(eq(projectScenes.projectId, project.id), eq(projectScenes.version, version)))
    .limit(1));
  if (!rows[0]) throw new Error('A listed scene of the project is not stored');
  const { [GAME_UI_SCENE_KEY]: gameUi, [DIALOGUE_SCENE_KEY]: dialogue } = project.sceneData as Record<string, unknown>;
  return {
    sceneData: {
      ...(rows[0].data as object),
      ...(gameUi === undefined ? {} : { [GAME_UI_SCENE_KEY]: gameUi }),
      ...(dialogue === undefined ? {} : { [DIALOGUE_SCENE_KEY]: dialogue }),
      [SCENE_ID_KEY]: wanted.id,
    },
  };
}

/**
 * Which scene people play now, as far as the published game says. An editor that opens a
 * project from before uses it to find the start scene. `null` when nothing is published.
 */
export async function getPublishedScene(projectId: string): Promise<{ id: string | null; name: string | null } | null> {
  const sql = getNeonSql();
  const rows = await queryWithResilience(() => sql`
    SELECT published_scene_data->>${SCENE_ID_KEY} AS id, published_scene_data->'metadata'->>'name' AS name
    FROM published_games WHERE project_id = ${projectId}::uuid AND status IN ('published', 'processing', 'flagged')
    ORDER BY updated_at DESC LIMIT 1`);
  return rows[0] ? { id: rows[0].id as string | null, name: rows[0].name as string | null } : null;
}

/** A response is limited to 4.5 MB, and the rest of a person's data has to fit, too. */
const MAX_EXPORT_BYTES = 3_500_000;

export interface ExportedProject {
  sceneData: unknown;
  /** In order. The open one is `sceneData`; the content of the others is under their version. */
  scenes: Array<{ id: string; name: string; isStart: boolean; open: boolean; version: string | null }>;
  contents: Record<string, unknown>;
}

/**
 * The scenes of all projects of a person, by project, for the export of their data. Each
 * content is there once, however many scenes have it. When they do not fit into one response,
 * each content is the address to download it from instead.
 */
export async function exportScenes(userId: string): Promise<Map<string, ExportedProject>> {
  const sql = getNeonSql();
  const [size] = await queryWithResilience(() => sql`
    SELECT (SELECT COALESCE(sum(octet_length(scene_data::text) + octet_length(COALESCE(scenes, 'null'::jsonb)::text)), 0) FROM projects WHERE user_id = ${userId}::uuid)
      + (SELECT COALESCE(sum(octet_length(s.data::text)), 0) FROM project_scenes s
         JOIN projects p ON p.id = s.project_id WHERE p.user_id = ${userId}::uuid) AS bytes`);
  const fits = Number(size.bytes) <= MAX_EXPORT_BYTES;
  const own = await queryWithResilience(() => sql`
    SELECT id, scenes, scene_data->>${SCENE_ID_KEY} AS open_id,
      CASE WHEN ${fits}::boolean THEN scene_data END AS scene_data
    FROM projects WHERE user_id = ${userId}::uuid`);
  const rows = !fits ? [] : await queryWithResilience(() => sql`
    SELECT s.project_id, s.version, s.data FROM project_scenes s
    JOIN projects p ON p.id = s.project_id WHERE p.user_id = ${userId}::uuid`);
  const stored = new Map(rows.map((row) => [`${row.project_id as string}/${row.version as string}`, row.data]));
  return new Map(own.map(({ id, scenes, open_id: openId, scene_data: sceneData }) => {
    const items = readSceneList(scenes)?.items ?? [];
    const versions = [...new Set(items.flatMap(({ version }) => version ?? []))];
    return [id as string, {
      sceneData: fits ? sceneData : { download: `/api/projects/${id as string}` },
      scenes: items.map((item) => ({ ...item, open: item.id === openId })),
      contents: Object.fromEntries(versions.map((version) => [
        version, fits ? stored.get(`${id as string}/${version}`) ?? null : { download: `/api/projects/${id as string}/scenes/${version}` },
      ])),
    }];
  }));
}
