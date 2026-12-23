/**
 * The scenes of a project in the database (#10600). The open scene is in `projects.scene_data`
 * with the project's menus and conversations, all scenes are in `project_scenes`, and
 * `projects.scenes` lists them.
 * See `specs/2026-12-23-project-scenes-in-the-cloud.md`.
 */

import { and, eq } from 'drizzle-orm';
import { getDb, getNeonSql, queryWithResilience } from '../db/client';
import { projects, projectScenes, type Project } from '../db/schema';
import { DIALOGUE_SCENE_KEY, GAME_UI_SCENE_KEY, readSceneId, SCENE_ID_KEY, splitProjectSet } from '../scenes/sceneSetKeys';
import { SCENE_LIMITS, SCENE_STORAGE_LIMITS, type SceneStorageTier } from './limits';
import { cutName, readSceneList, type SceneItem } from './sceneList';

/** How long content stays that no list names: a save may still be sending the list for it. */
const UNLISTED_FOR = '1 day';
/** The same when the project is full. A save takes minutes at most. */
const UNLISTED_WHEN_FULL = '1 hour';
/** Each row counts at least this much, so that tiny ones cannot be stored without end. */
const MIN_ROW_BYTES = 1000;

const byteLength = (json: string) => new TextEncoder().encode(json).length;

/** The size that a row counts with. */
const counted = (bytes: number) => Math.max(bytes, MIN_ROW_BYTES);

/**
 * SQL for the storage limit of this person's plan. Every statement of one transaction sees what
 * the ones before it did, and `lock` makes uploads and saves of one person wait for each other,
 * so that two at once cannot both take the last room.
 */
function storage(userId: string, projectId: string, tier: SceneStorageTier) {
  const sql = getNeonSql();
  const { bytes, per } = SCENE_STORAGE_LIMITS[tier];
  const isShared = per === 'account';
  const inScope = sql`p.user_id = ${userId}::uuid AND (${isShared}::boolean OR p.id = ${projectId}::uuid)`;
  const used = sql`(
    SELECT COALESCE(sum(GREATEST(s.byte_size, ${MIN_ROW_BYTES}::integer)), 0)
    FROM project_scenes s JOIN projects p ON p.id = s.project_id WHERE ${inScope})`;
  return {
    limit: bytes,
    used,
    lock: sql`SELECT pg_advisory_xact_lock(hashtext(${`project-scenes:${userId}`}))`,
    /** The project itself, in a statement of its own: the next one then sees what the last upload or save left. */
    lockProject: sql`SELECT id FROM projects WHERE id = ${projectId}::uuid AND user_id = ${userId}::uuid FOR UPDATE`,
    makeRoomFor: (added: number) => sql`
      DELETE FROM project_scenes s USING projects p
      WHERE s.project_id = p.id AND ${inScope}
        AND ${used} + ${added}::integer > ${bytes}::integer
        AND s.stored_at < now() - ${UNLISTED_WHEN_FULL}::interval
        AND s.version NOT IN (
          SELECT item->>'version' FROM jsonb_array_elements(COALESCE(p.scenes->'items', '[]'::jsonb)) AS item WHERE item->>'version' IS NOT NULL)`,
  };
}

/**
 * Store the content of one scene. It is not part of the project until a save lists it.
 * @returns `not_found` when this person has no such project, whether or not someone else has.
 */
export async function storeSceneVersion(
  userId: string, tier: SceneStorageTier, projectId: string, version: string, data: unknown,
): Promise<'stored' | 'not_found' | 'storage_full'> {
  const sql = getNeonSql();
  const json = JSON.stringify(data);
  const bytes = byteLength(json);
  const { limit, used, lock, lockProject, makeRoomFor } = storage(userId, projectId, tier);
  const results = await queryWithResilience(() => sql.transaction([
    lock,
    lockProject,
    sql`
      UPDATE project_scenes s SET stored_at = now() FROM projects p
      WHERE p.id = ${projectId}::uuid AND p.user_id = ${userId}::uuid AND s.project_id = p.id AND s.version = ${version}
      RETURNING s.version`,
    makeRoomFor(counted(bytes)),
    sql`
      INSERT INTO project_scenes (project_id, version, data, byte_size)
      SELECT id, ${version}, ${json}::jsonb, ${bytes}::integer FROM projects
      WHERE id = ${projectId}::uuid AND user_id = ${userId}::uuid
        AND ${used} + ${counted(bytes)}::integer <= ${limit}::integer
      ON CONFLICT (project_id, version) DO NOTHING
      RETURNING version`,
  ]));
  if (results[1].length === 0) return 'not_found';
  return results[2].length > 0 || results[4].length > 0 ? 'stored' : 'storage_full';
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
  /** The open scene, with the project's menus and conversations. */
  sceneData: Record<string, unknown>;
  /** The version of the open scene without them. The caller has checked it. */
  openVersion: string;
  /** The `saveRevision` that the editor opened or last saved, and `updatedAt` with it, in milliseconds. */
  baseRevision: number;
  baseUpdatedAt: number;
  saveId: string;
  /** All scenes. Left out by an editor that could not load them: then the stored list stays. */
  scenes?: SceneItem[] | undefined;
}

export type ProjectSaveResult =
  | { status: 'saved'; saveRevision: number; updatedAt: Date }
  | { status: 'not_found' }
  /** The project was saved by someone else since. `saveId` is that save's, if it has one. */
  | { status: 'conflict'; saveRevision: number; saveId: string | null; updatedAt: Date }
  /** Content of these versions has to be sent first. None: it has arrived in the meantime. */
  | { status: 'missing'; versions: string[] }
  /** The listed scenes together are bigger than a browser can hold. */
  | { status: 'too_big' }
  | { status: 'storage_full' }
  /** The list was left out, and another scene is open than the stored list says. */
  | { status: 'list_required' };

/**
 * Replace the open scene and the list of scenes together, or change nothing.
 *
 * The open scene is stored twice: complete in `scene_data`, where everything has always read
 * it, and as a version like the others. A server from before knows only the first, and would
 * leave nothing of this scene when it saves another one.
 */
export async function saveProject(userId: string, tier: SceneStorageTier, projectId: string, save: ProjectSave): Promise<ProjectSaveResult> {
  const sql = getNeonSql();
  const { limit, used, lock, lockProject, makeRoomFor } = storage(userId, projectId, tier);
  const { openVersion, saveId } = save;
  // One for each scene that is listed, because a version can be listed many times.
  const allListed = (save.scenes ?? []).flatMap(({ version }) => version ?? []);
  const listed = JSON.stringify(allListed);
  const others = JSON.stringify([...new Set(allListed)].filter((version) => version !== openVersion));
  const openId = readSceneId(save.sceneData);
  const metadata = save.sceneData.metadata as { name?: unknown } | undefined;
  const openName = cutName(typeof metadata?.name === 'string' && metadata.name.trim() !== '' ? metadata.name : 'Scene');
  const list = save.scenes === undefined ? null : JSON.stringify({ items: save.scenes });
  const content = JSON.stringify(splitProjectSet(save.sceneData).scene);
  const bytes = byteLength(content);

  const milliseconds = (time: ReturnType<typeof sql>) => sql`floor(extract(epoch FROM ${time}) * 1000)::bigint`;
  const now = sql`date_trunc('milliseconds', now())`;
  const listedBytes = sql`(
    SELECT COALESCE(sum(CASE WHEN wanted.version = ${openVersion} THEN ${bytes}::integer ELSE s.byte_size END), 0)
    FROM jsonb_array_elements_text(${listed}::jsonb) AS wanted(version)
    LEFT JOIN project_scenes s ON s.project_id = ${projectId}::uuid AND s.version = wanted.version)`;
  const missing = sql`ARRAY(
    SELECT wanted.version FROM jsonb_array_elements_text(${others}::jsonb) AS wanted(version)
    WHERE NOT EXISTS (SELECT 1 FROM project_scenes s WHERE s.project_id = ${projectId}::uuid AND s.version = wanted.version))`;
  /** The version of the open scene as it was saved the last time. */
  const lastOpen = sql`(
    SELECT item->>'version' FROM jsonb_array_elements(p.scenes->'items') AS item WHERE item->>'id' = p.scenes->>'openId' LIMIT 1)`;
  // What this save adds, and what it frees: the open scene is stored again with each save, so its last version goes at once.
  const adds = sql`(CASE
    WHEN ${list}::jsonb IS NULL AND p.scenes IS NULL THEN 0
    WHEN EXISTS (SELECT 1 FROM project_scenes s WHERE s.project_id = p.id AND s.version = ${openVersion}) THEN 0
    ELSE ${counted(bytes)}::integer END)`;
  const frees = sql`COALESCE((
    SELECT GREATEST(s.byte_size, ${MIN_ROW_BYTES}::integer) FROM project_scenes s
    WHERE s.project_id = p.id AND s.version = ${lastOpen} AND s.version <> ${openVersion}
      AND s.version NOT IN (SELECT jsonb_array_elements_text(${others}::jsonb))), 0)`;
  // Someone who has less than they store, after a change of plan, can still save what does not add to it.
  const fits = sql`(${used} - ${frees} + ${adds} <= ${limit}::integer OR ${adds} <= ${frees})`;
  // Without a list, only the time shows that a server from before has saved, or that the project was
  // renamed. It does no harm to ask in the second case.
  const isBase = sql`(p.save_revision = ${save.baseRevision}::integer AND (
    (p.scenes->>'savedAt')::bigint = ${milliseconds(sql`p.updated_at`)}
    OR ${milliseconds(sql`p.updated_at`)} = ${save.baseUpdatedAt}::bigint))`;
  const knowsOpenScene = sql`(${list}::jsonb IS NOT NULL OR p.scenes IS NULL OR p.scene_data->>${SCENE_ID_KEY} = ${openId}::text)`;

  const results = await queryWithResilience(() => sql.transaction([
    lock,
    lockProject,
    makeRoomFor(counted(bytes)),
    sql`
      WITH before AS MATERIALIZED (
        SELECT p.id, ${lastOpen} AS last_open FROM projects p WHERE p.id = ${projectId}::uuid
      ), saved AS (
        UPDATE projects p SET
          name = COALESCE(${save.name ?? null}::text, name),
          thumbnail = CASE WHEN ${save.thumbnail !== undefined}::boolean THEN ${save.thumbnail ?? null}::text ELSE thumbnail END,
          entity_count = COALESCE(${save.entityCount ?? null}::integer, entity_count),
          scene_data = ${JSON.stringify(save.sceneData)}::jsonb,
          scenes = COALESCE(${list}::jsonb, p.scenes || jsonb_build_object('items', (
            SELECT jsonb_agg(CASE WHEN item->>'id' = ${openId}::text THEN item || jsonb_build_object('version', ${openVersion}::text) ELSE item END ORDER BY position)
            FROM jsonb_array_elements(p.scenes->'items') WITH ORDINALITY AS listed(item, position))
            -- A server from before can have put a scene there that the list lacks.
            || CASE WHEN p.scenes->'items' @> jsonb_build_array(jsonb_build_object('id', ${openId}::text)) THEN '[]'::jsonb
              ELSE jsonb_build_array(jsonb_build_object('id', ${openId}::text, 'name', ${openName}::text, 'isStart', false, 'version', ${openVersion}::text)) END))
            || jsonb_build_object('saveId', ${saveId}::text, 'openId', ${openId}::text, 'savedAt', ${milliseconds(now)}),
          save_revision = save_revision + 1,
          updated_at = ${now}
        WHERE p.id = ${projectId}::uuid AND p.user_id = ${userId}::uuid
          AND ${isBase} AND ${knowsOpenScene} AND ${fits}
          AND cardinality(${missing}) = 0
          AND ${listedBytes} <= ${SCENE_LIMITS.bytesListed}::integer
        RETURNING p.id, p.scenes, p.save_revision, p.updated_at
      ), stored AS (
        INSERT INTO project_scenes (project_id, version, data, byte_size)
        SELECT id, ${openVersion}, ${content}::jsonb, ${bytes}::integer FROM saved WHERE scenes IS NOT NULL
        ON CONFLICT (project_id, version) DO UPDATE SET stored_at = now()
      ), cleaned AS (
        DELETE FROM project_scenes s USING saved, before
        WHERE saved.scenes IS NOT NULL AND s.project_id = saved.id AND s.version <> ${openVersion}
          AND (s.stored_at < now() - ${UNLISTED_FOR}::interval OR s.version = before.last_open)
          AND s.version NOT IN (SELECT item->>'version' FROM jsonb_array_elements(saved.scenes->'items') AS item WHERE item->>'version' IS NOT NULL)
      )
      SELECT save_revision, updated_at FROM saved`,
    sql`
      SELECT p.save_revision, p.updated_at, p.scenes->>'saveId' AS save_id, ${isBase} AS is_base, ${knowsOpenScene} AS knows_open_scene,
        ${fits} AS fits, ${missing} AS missing, ${listedBytes} > ${SCENE_LIMITS.bytesListed}::integer AS too_big
      FROM projects p WHERE p.id = ${projectId}::uuid AND p.user_id = ${userId}::uuid`,
  ]));
  const [saved] = results[3];
  if (saved) return { status: 'saved', saveRevision: Number(saved.save_revision), updatedAt: new Date(saved.updated_at as string) };

  const [state] = results[4];
  if (!state) return { status: 'not_found' };
  if (!state.is_base) {
    const newest = { saveRevision: Number(state.save_revision), updatedAt: new Date(state.updated_at as string) };
    // The database can have finished a save whose answer was lost, and the statement was tried again.
    if (state.save_id === saveId) return { status: 'saved', ...newest };
    return { status: 'conflict', ...newest, saveId: state.save_id as string | null };
  }
  const missingVersions = state.missing as string[];
  if (missingVersions.length > 0) return { status: 'missing', versions: missingVersions };
  if (state.too_big) return { status: 'too_big' };
  if (!state.knows_open_scene) return { status: 'list_required' };
  return { status: 'storage_full' };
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
  // The latest, also when a server from before has written it.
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
  /** In order. The content of each is under its version. */
  scenes: Array<{ id: string; name: string; isStart: boolean; open: boolean; version: string | null }>;
  /** Also of versions that were replaced lately, or not listed yet. */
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
  const rows = await queryWithResilience(() => sql`
    SELECT s.project_id, s.version, CASE WHEN ${fits}::boolean THEN s.data END AS data FROM project_scenes s
    JOIN projects p ON p.id = s.project_id WHERE p.user_id = ${userId}::uuid ORDER BY s.stored_at, s.version`);
  return new Map(own.map(({ id, scenes, open_id: openId, scene_data: sceneData }) => {
    const items = readSceneList(scenes)?.items ?? [];
    return [id as string, {
      sceneData: fits ? sceneData : { download: `/api/projects/${id as string}` },
      scenes: items.map((item) => ({ ...item, open: item.id === openId })),
      contents: Object.fromEntries(rows.filter((row) => row.project_id === id).map(({ version, data }) => [
        version, fits ? data : { download: `/api/projects/${id as string}/scenes/${version as string}` },
      ])),
    }];
  }));
}
