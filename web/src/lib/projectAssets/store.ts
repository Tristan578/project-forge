/**
 * The files stored with a project (#10565): uploading, listing and deleting them.
 * Spec: `specs/2026-12-22-project-assets.md`.
 *
 * One object holds each distinct content, however many projects use it. These rules keep
 * rows and objects in step:
 *
 * - An object is written only after its row exists, marked `deleting_at`. A row loses the
 *   mark once the object is whole. A failure in between leaves a marked row, so no object
 *   is ever unknown to the database.
 * - Linking a file to content, and marking content for deletion, both take a lock on its
 *   hash first. Each statement after that sees what the other has committed.
 * - An upload counts towards the storage of its owner until its object is empty.
 * - neon-http has no interactive transactions, so every decision is made inside SQL.
 *
 * Queries go through Drizzle where it can express them. Raw SQL is for the batches that
 * need `sql.transaction`, because Drizzle has no transactions with neon-http.
 */
import 'server-only';
import { randomUUID, createHash } from 'node:crypto';
import { and, asc, eq, inArray, isNotNull, sql as fragment } from 'drizzle-orm';
import { getDb, getNeonSql, queryWithResilience } from '@/lib/db/client';
import { assetBlobs, assetUploads, projectAssets, projects } from '@/lib/db/schema';
import { PROJECT_ASSET_LIMITS, projectAssetTotalLimit, type ProjectAssetKind } from '@/lib/config/projectAssets';
import { captureException } from '@/lib/monitoring/sentry-server';
import {
  copyInR2, deleteManyFromR2, getSignedDownloadUrl, emptyInR2, presignUpload, readFileFromR2, withStatusSidecars,
  type PresignedUpload,
} from '@/lib/storage/r2';
import { AssetRefusedError, inspectAsset } from './inspect';

const UPLOAD_MINUTES = 15;
/** Files of one person that are checked at the same time. Each takes several times its size. */
const PARALLEL_CHECKS = 2;
/** Longer than the route that checks a file may run, so an older claim is of one that died. */
const CLAIM_SECONDS = 90;
const PARALLEL_WRITES = 20;
const FOREIGN_KEY_VIOLATION = '23503';
const UNDEFINED_TABLE = '42P01';
const DOWNLOAD_SECONDS = 15 * 60;
/** Each blob is an object and its status file; one sweep takes at most 5,000 keys. */
const BLOBS_PER_SWEEP = 2_000;

export interface NewAsset {
  assetId: string;
  kind: ProjectAssetKind;
  name: string;
  contentType: string;
  byteSize: number;
  /** Lower-case hex. */
  sha256: string;
}

export interface StoredAsset {
  assetId: string;
  kind: ProjectAssetKind;
  name: string;
  byteSize: number;
  /** Lasts 15 minutes. */
  url: string;
}

export type BeginUpload =
  | { status: 'stored' }
  | { status: 'upload'; uploadId: string; upload: PresignedUpload }
  | { status: 'not_found' }
  | { status: 'too_many_files' }
  | { status: 'over_quota'; usedBytes: number; limitBytes: number };

/** `busy`: two other files of this person are being checked, or this one is. */
export type CompleteUpload = 'stored' | 'not_found' | 'busy';

const uploadKey = (uploadId: string) => `uploads/${uploadId}`;

type Sql = ReturnType<typeof getNeonSql>;
const lockQuota = (sql: Sql, userId: string) =>
  sql`SELECT pg_advisory_xact_lock(hashtextextended('asset-quota:' || ${userId}, 0))`;
const lockHash = (sql: Sql, sha256: string) =>
  sql`SELECT pg_advisory_xact_lock(hashtextextended('asset-blob:' || ${sha256}, 0))`;

/**
 * What a person stores: each distinct file once, plus uploads in progress. The files of
 * published games count too, or publishing and then deleting a file would store it for free.
 */
const usedBytes = (sql: Sql, userId: string) => sql`
  (SELECT COALESCE(SUM(byte_size), 0) FROM asset_blobs WHERE id IN (
    SELECT pa.blob_id FROM project_assets pa JOIN projects p ON p.id = pa.project_id
    WHERE p.user_id = ${userId}::uuid AND pa.origin <> 'remix'
    UNION
    SELECT ga.blob_id FROM published_game_assets ga JOIN published_games g ON g.id = ga.game_id
    WHERE g.user_id = ${userId}::uuid AND ga.origin <> 'remix'
  )) + (SELECT COALESCE(SUM(byte_size), 0) FROM asset_uploads WHERE user_id = ${userId}::uuid)`;

/**
 * End these uploads. Their signed addresses can still work, and accept a file only where
 * there is none, so an empty object is left there until the bucket's rule removes it. An
 * upload whose object could not be emptied goes on counting. Never throws.
 */
async function closeUploads(uploadIds: string[]): Promise<void> {
  if (uploadIds.length === 0) return;
  try {
    const emptied = await emptyUploadObjects(uploadIds);
    if (emptied.length > 0) await queryWithResilience(() => getDb().delete(assetUploads).where(inArray(assetUploads.id, emptied)));
    if (emptied.length < uploadIds.length) {
      await queryWithResilience(() => getDb().update(assetUploads).set({ closed: true }).where(inArray(assetUploads.id, uploadIds)));
    }
  } catch (error) {
    captureException(error, { scope: 'projectAssets.closeUploads', count: uploadIds.length });
  }
}

/** Empty what was uploaded for these. Never throws. @returns The ids for which it worked. */
export async function emptyUploadObjects(uploadIds: string[]): Promise<string[]> {
  const emptied: string[] = [];
  for (let at = 0; at < uploadIds.length; at += PARALLEL_WRITES) {
    const some = uploadIds.slice(at, at + PARALLEL_WRITES);
    const results = await Promise.allSettled(some.map((id) => emptyInR2(uploadKey(id))));
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') emptied.push(some[index]);
      else captureException(result.reason, { scope: 'projectAssets.emptyUpload' });
    });
  }
  return emptied;
}

/**
 * Reserve room for a file and sign its upload. When this person already stores the same
 * content, it is linked instead. That is not offered for other people's files: it would
 * hand a file to anyone who knows its hash.
 */
export async function beginAssetUpload(
  user: { id: string; tier: string }, projectId: string, asset: NewAsset,
): Promise<BeginUpload> {
  const sql = getNeonSql();
  const uploadId = randomUUID();
  const limitBytes = projectAssetTotalLimit(user.tier);
  // What this one replaces, and what nobody finished. A file that is being checked stays.
  const over = await queryWithResilience(() => getDb()
    .update(assetUploads).set({ closed: true })
    .where(and(
      eq(assetUploads.userId, user.id),
      fragment`(${assetUploads.claimedAt} IS NULL OR ${assetUploads.claimedAt} < now() - ${CLAIM_SECONDS} * interval '1 second')`,
      fragment`(${assetUploads.closed} OR ${assetUploads.expiresAt} <= now() OR (
        ${assetUploads.projectId} = ${projectId}::uuid AND ${assetUploads.assetId} = ${asset.assetId}::uuid
        AND (${assetUploads.sha256}, ${assetUploads.byteSize}, ${assetUploads.kind})
          <> (${asset.sha256}::text, ${asset.byteSize}::bigint, ${asset.kind}::text)))`,
    ))
    .returning({ id: assetUploads.id }));
  await closeUploads(over.map(({ id }) => id));
  const results = await queryWithResilience(() => sql.transaction([
    lockQuota(sql, user.id),
    lockHash(sql, asset.sha256),
    // The same file again takes the room it has already.
    sql`UPDATE asset_uploads SET expires_at = now() + ${UPLOAD_MINUTES} * interval '1 minute'
      WHERE user_id = ${user.id}::uuid AND project_id = ${projectId}::uuid AND asset_id = ${asset.assetId}::uuid
        AND sha256 = ${asset.sha256} AND byte_size = ${asset.byteSize}::bigint AND kind = ${asset.kind} AND NOT closed
      RETURNING id`,
    sql`
      INSERT INTO project_assets (project_id, asset_id, blob_id, kind, name)
      SELECT p.id, ${asset.assetId}::uuid, b.id, ${asset.kind}, ${asset.name}
      FROM projects p, asset_blobs b
      WHERE p.id = ${projectId}::uuid AND p.user_id = ${user.id}::uuid
        AND b.sha256 = ${asset.sha256} AND b.deleting_at IS NULL
        -- An image is not a model, whatever the request says.
        AND (b.content_type LIKE 'model/%') = (${asset.kind} = 'model')
        AND EXISTS (
          SELECT 1 FROM project_assets mine JOIN projects q ON q.id = mine.project_id
          WHERE mine.blob_id = b.id AND q.user_id = ${user.id}::uuid AND mine.origin <> 'remix'
          -- Or only a game of this person still has it.
          UNION ALL
          SELECT 1 FROM published_game_assets ga JOIN published_games g ON g.id = ga.game_id
          WHERE ga.blob_id = b.id AND g.user_id = ${user.id}::uuid AND ga.origin <> 'remix'
        )
        AND (SELECT count(*) FROM project_assets WHERE project_id = p.id) < ${PROJECT_ASSET_LIMITS.filesPerProject}
      ON CONFLICT (project_id, asset_id) DO NOTHING`,
    sql`
      SELECT EXISTS (SELECT 1 FROM projects WHERE id = ${projectId}::uuid AND user_id = ${user.id}::uuid) AS found,
        EXISTS (SELECT 1 FROM project_assets pa JOIN projects p ON p.id = pa.project_id
          WHERE pa.project_id = ${projectId}::uuid AND pa.asset_id = ${asset.assetId}::uuid
            AND p.user_id = ${user.id}::uuid) AS stored,
        (SELECT count(*) FROM project_assets WHERE project_id = ${projectId}::uuid)
          + (SELECT count(*) FROM asset_uploads WHERE project_id = ${projectId}::uuid AND NOT closed) AS files,
        ${usedBytes(sql, user.id)} AS used`,
    sql`
      INSERT INTO asset_uploads (id, user_id, project_id, asset_id, kind, name, sha256, byte_size, expires_at)
      SELECT ${uploadId}::uuid, p.user_id, p.id, ${asset.assetId}::uuid, ${asset.kind}, ${asset.name},
        ${asset.sha256}, ${asset.byteSize}::bigint, now() + ${UPLOAD_MINUTES} * interval '1 minute'
      FROM projects p
      WHERE p.id = ${projectId}::uuid AND p.user_id = ${user.id}::uuid
        AND NOT EXISTS (SELECT 1 FROM project_assets
          WHERE project_id = p.id AND asset_id = ${asset.assetId}::uuid)
        AND NOT EXISTS (SELECT 1 FROM asset_uploads
          WHERE project_id = p.id AND asset_id = ${asset.assetId}::uuid AND NOT closed)
        AND (SELECT count(*) FROM project_assets WHERE project_id = p.id)
          + (SELECT count(*) FROM asset_uploads WHERE project_id = p.id AND NOT closed) < ${PROJECT_ASSET_LIMITS.filesPerProject}
        AND ${usedBytes(sql, user.id)} + ${asset.byteSize}::bigint <= ${limitBytes}::bigint
      RETURNING id`,
  ]), { maxAttempts: 1 });
  const [state] = results[4];
  if (!state.found) return { status: 'not_found' };
  if (state.stored) return { status: 'stored' };
  const reserved = [...results[2], ...results[5]][0]?.id as string | undefined;
  if (reserved) return { status: 'upload', uploadId: reserved, upload: await presignUpload(uploadKey(reserved), asset) };
  if (Number(state.files) >= PROJECT_ASSET_LIMITS.filesPerProject) return { status: 'too_many_files' };
  return { status: 'over_quota', usedBytes: Number(state.used), limitBytes };
}

/**
 * Check an uploaded file and make it part of the project.
 * @returns `not_found` when there is no such upload, or its bytes never arrived.
 * @throws {AssetRefusedError} When the file may not be stored. Nothing of it is kept.
 */
export async function completeAssetUpload(userId: string, projectId: string, uploadId: string): Promise<CompleteUpload> {
  const sql = getNeonSql();
  // Claimed before anything is read, so that many calls cannot fill the server's memory.
  const [, claimed, waiting] = await queryWithResilience(() => sql.transaction([
    lockQuota(sql, userId),
    sql`
      UPDATE asset_uploads SET claimed_at = now(), expires_at = GREATEST(expires_at, now() + ${CLAIM_SECONDS} * interval '1 second')
      WHERE id = ${uploadId}::uuid AND user_id = ${userId}::uuid AND project_id = ${projectId}::uuid
        AND expires_at > now() AND NOT closed
        AND (claimed_at IS NULL OR claimed_at < now() - ${CLAIM_SECONDS} * interval '1 second')
        AND (SELECT count(*) FROM asset_uploads WHERE user_id = ${userId}::uuid
          AND claimed_at >= now() - ${CLAIM_SECONDS} * interval '1 second') < ${PARALLEL_CHECKS}
      RETURNING kind, sha256, byte_size`,
    sql`SELECT 1 FROM asset_uploads WHERE id = ${uploadId}::uuid AND user_id = ${userId}::uuid
      AND project_id = ${projectId}::uuid AND expires_at > now() AND NOT closed`,
  ]), { maxAttempts: 1 });
  const [upload] = claimed;
  if (!upload) return waiting.length > 0 ? 'busy' : 'not_found';
  try {
    const stored = await storeUpload(uploadId, upload as { kind: string; sha256: string; byte_size: string });
    if (stored !== 'not_sent') return stored ? 'stored' : 'not_found';
  } catch (error) {
    if (error instanceof AssetRefusedError) await closeUploads([uploadId]);
    else await release();
    throw error;
  }
  await release();
  return 'not_found';

  /** Let it be tried again at once. */
  async function release(): Promise<void> {
    await queryWithResilience(() => getDb().update(assetUploads).set({ claimedAt: null }).where(eq(assetUploads.id, uploadId)))
      .catch((error: unknown) => captureException(error, { scope: 'projectAssets.releaseClaim' }));
  }
}

/** @returns False when the project went in the meantime. */
async function storeUpload(
  uploadId: string, upload: { kind: string; sha256: string; byte_size: string },
): Promise<boolean | 'not_sent'> {
  const sql = getNeonSql();
  const { sha256 } = upload;
  const from = uploadKey(uploadId);
  const file = await readFileFromR2(from, PROJECT_ASSET_LIMITS.fileBytes);
  if (!file) return 'not_sent';
  // The reservation was for this size, and the hash decides whose content it joins.
  if (file.bytes.length !== Number(upload.byte_size) ||
      createHash('sha256').update(file.bytes).digest('hex') !== sha256) {
    throw new AssetRefusedError('The file changed while it was uploaded. Try again.');
  }
  const contentType = inspectAsset(upload.kind as ProjectAssetKind, file.bytes);

  const blobId = randomUUID();
  const objectKey = `blobs/${sha256}/${blobId}`;
  await queryWithResilience(() => getDb().insert(assetBlobs)
    .values({ id: blobId, sha256, byteSize: file.bytes.length, contentType, objectKey, deletingAt: fragment`now()` }));
  // When this fails or takes too long, the storage can still finish it. So the row stays,
  // marked as unused, and is what the clean-up finds the object by.
  await copyInR2(from, objectKey, file.etag, contentType);
  let kept: boolean;
  try {
    kept = await link();
  } catch (error) {
    await releaseAssetBlobs([blobId]);
    // The project went while its file was linked.
    if ((error as { code?: unknown } | null)?.code === FOREIGN_KEY_VIOLATION) return false;
    throw error;
  }
  // Unused when the content was stored already, or the project went before that.
  await releaseAssetBlobs([blobId]);
  await closeUploads([uploadId]);
  return kept;

  async function link(): Promise<boolean> {
    const results = await queryWithResilience(() => sql.transaction([
      lockHash(sql, sha256),
      // Keep the new object only if nobody stores this content yet.
      sql`
        UPDATE asset_blobs SET deleting_at = NULL
        WHERE id = ${blobId}::uuid AND NOT EXISTS (
          SELECT 1 FROM asset_blobs WHERE sha256 = ${sha256} AND deleting_at IS NULL)`,
      sql`
        INSERT INTO project_assets (project_id, asset_id, blob_id, kind, name)
        SELECT u.project_id, u.asset_id, b.id, u.kind, u.name
        FROM asset_uploads u JOIN asset_blobs b ON b.sha256 = u.sha256 AND b.deleting_at IS NULL
        WHERE u.id = ${uploadId}::uuid
        ON CONFLICT (project_id, asset_id) DO NOTHING`,
      sql`UPDATE asset_uploads SET closed = true WHERE id = ${uploadId}::uuid RETURNING id`,
    ]));
    return results[3].length > 0;
  }
}

/** @returns The project's files, or null when it is not this person's. */
export async function listProjectAssets(userId: string, projectId: string): Promise<StoredAsset[] | null> {
  const rows = await queryWithResilience(() => getDb()
    .select({ asset: projectAssets, byteSize: assetBlobs.byteSize, objectKey: assetBlobs.objectKey })
    .from(projects)
    // One row without a file for a project that has none.
    .leftJoin(projectAssets, eq(projectAssets.projectId, projects.id))
    .leftJoin(assetBlobs, eq(assetBlobs.id, projectAssets.blobId))
    .where(and(eq(projects.id, projectId), eq(projects.userId, userId)))
    .orderBy(asc(projectAssets.createdAt)));
  if (rows.length === 0) return null;
  return Promise.all(rows.flatMap(({ asset, byteSize, objectKey }) => (asset === null ? [] : [(async () => ({
    assetId: asset.assetId,
    kind: asset.kind as ProjectAssetKind,
    name: asset.name,
    byteSize: byteSize!,
    url: await getSignedDownloadUrl(objectKey!, DOWNLOAD_SECONDS),
  }))()])));
}

/** Nothing links to this content. Ask under the lock on its hash. */
const isUnused = (sql: Sql) => sql`
  NOT EXISTS (SELECT 1 FROM project_assets WHERE blob_id = b.id)
  AND NOT EXISTS (SELECT 1 FROM published_game_assets WHERE blob_id = b.id)`;

/**
 * Lock the hashes of these blobs, as everything does that links content or decides that it
 * is unused. In one order, so that two of them cannot wait for each other.
 */
export const lockBlobs = (sql: Sql, blobIds: string[]) => sql`
  SELECT pg_advisory_xact_lock(hashtextextended('asset-blob:' || sha256, 0)) FROM (
    SELECT DISTINCT sha256 FROM asset_blobs
    WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(blobIds)}::jsonb))
    ORDER BY sha256
  ) hashes`;

/**
 * Mark those of these blobs that nothing uses any more, in the transaction that took their
 * links away. `releaseAssetBlobs` deletes them after it.
 */
export const markUnusedBlobs = (sql: Sql, blobIds: string[]) => sql`
  UPDATE asset_blobs b SET deleting_at = now()
  WHERE b.deleting_at IS NULL
    AND b.id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(blobIds)}::jsonb))
    AND ${isUnused(sql)}`;

/**
 * For the transaction that deletes projects with the games made of them: put `lock` first,
 * and `blobs` and `mark` before the games and projects go. `target` selects the ids of
 * those projects.
 *
 * `mark` marks the content that nothing else uses, so that a file which is still there when
 * the function dies is known. `releaseAssetBlobs` deletes it after the commit: give it what
 * `blobs` returned.
 *
 * The mark is not a permission to delete: a file that is linked between the two can be
 * marked and in use. Whoever deletes has to look for its use again, as `releaseSome` does.
 */
export function markBlobsOfProjects(
  sql: Sql, target: ReturnType<Sql>,
): { lock: ReturnType<Sql>; blobs: ReturnType<Sql>; mark: ReturnType<Sql> } {
  const games = sql`SELECT id FROM published_games WHERE project_id IN (${target})`;
  const used = sql`
    SELECT blob_id FROM project_assets WHERE project_id IN (${target})
    UNION SELECT blob_id FROM published_game_assets WHERE game_id IN (${games})`;
  return {
    // Linking a file takes the same lock before it looks for its content.
    lock: sql`
      SELECT pg_advisory_xact_lock(hashtextextended('asset-blob:' || sha256, 0)) FROM (
        SELECT DISTINCT sha256 FROM asset_blobs WHERE id IN (${used}) ORDER BY sha256
      ) hashes`,
    blobs: used,
    mark: sql`
      UPDATE asset_blobs b SET deleting_at = now()
      WHERE b.deleting_at IS NULL AND b.id IN (${used})
        AND NOT EXISTS (SELECT 1 FROM project_assets other
          WHERE other.blob_id = b.id AND other.project_id NOT IN (${target}))
        AND NOT EXISTS (SELECT 1 FROM published_game_assets other
          WHERE other.blob_id = b.id AND other.game_id NOT IN (${games}))`,
  };
}

/**
 * Run the transaction that deletes projects or an account. A database without migration 0017
 * has no stored files, so `fileStatements` are left out there: a missing table must not keep
 * people from deleting their account. This does not look at whether the storage is switched on,
 * because files that were stored before it was switched off have to be deleted, too.
 *
 * @param fileStatements Those of `statements` that use the tables for files.
 * @returns The rows of each statement, and none for a statement that was left out.
 */
export async function deleteWithFiles(
  sql: Sql, statements: ReturnType<Sql>[], fileStatements: readonly ReturnType<Sql>[],
): Promise<Record<string, unknown>[][]> {
  const run = (queries: ReturnType<Sql>[]) => queryWithResilience(() => sql.transaction(queries));
  try {
    return await run(statements);
  } catch (error) {
    const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
    if (code !== UNDEFINED_TABLE || !/"(asset_blobs|asset_uploads|project_assets|published_game_assets)"/.test(String(message))) throw error;
    // Postgres names the first table it misses. While `project_assets` is there, it can name
    // files, and deleting without a look at them would leave them behind with no trace.
    const [found] = await queryWithResilience(() => sql`SELECT to_regclass('project_assets') IS NOT NULL AS stored`);
    if (found.stored) throw error;
    captureException(error, { scope: 'projectAssets.tablesMissing' });
    // Nothing of the first attempt was kept.
    return run(statements.map((statement) => (fileStatements.includes(statement) ? sql`SELECT 1 WHERE false` : statement)));
  }
}

/**
 * Delete each of these blobs that no project and no game uses. Call it after the rows that used them
 * are gone. Never throws: what could not be deleted keeps its mark in the database.
 */
export async function releaseAssetBlobs(blobIds: string[]): Promise<void> {
  try {
    for (let at = 0; at < blobIds.length; at += BLOBS_PER_SWEEP) {
      await releaseSome(blobIds.slice(at, at + BLOBS_PER_SWEEP));
    }
  } catch (error) {
    captureException(error, { scope: 'projectAssets.release', count: blobIds.length });
  }
}

async function releaseSome(blobIds: string[]): Promise<void> {
  const sql = getNeonSql();
  const ids = JSON.stringify(blobIds);
  const results = await queryWithResilience(() => sql.transaction([
    lockBlobs(sql, blobIds),
    sql`
      UPDATE asset_blobs b SET deleting_at = COALESCE(b.deleting_at, now())
      WHERE b.id IN (SELECT value::uuid FROM jsonb_array_elements_text(${ids}::jsonb))
        AND ${isUnused(sql)}
      RETURNING b.id, b.object_key`,
  ]));
  const unused = results[1];
  if (unused.length === 0) return;
  const sweep = await deleteManyFromR2(withStatusSidecars(unused.map((row) => row.object_key as string)));
  const failed = new Set(sweep.failedKeys);
  const deleted = unused.filter((row) =>
    withStatusSidecars([row.object_key as string]).every((key) => !failed.has(key)));
  if (deleted.length < unused.length) {
    captureException(new Error('Some stored files could not be deleted'), {
      scope: 'projectAssets.release', left: unused.length - deleted.length, errors: sweep.errors.slice(0, 5),
    });
  }
  if (deleted.length === 0) return;
  await queryWithResilience(() => getDb().delete(assetBlobs)
    .where(and(isNotNull(assetBlobs.deletingAt), inArray(assetBlobs.id, deleted.map((row) => row.id as string)))));
}
