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
 * - neon-http has no interactive transactions, so every decision is made inside SQL.
 */
import 'server-only';
import { randomUUID, createHash } from 'node:crypto';
import { getNeonSql, queryWithResilience } from '@/lib/db/client';
import { PROJECT_ASSET_LIMITS, projectAssetTotalLimit, type ProjectAssetKind } from '@/lib/config/projectAssets';
import { captureException } from '@/lib/monitoring/sentry-server';
import {
  copyInR2, deleteManyFromR2, getSignedDownloadUrl, presignUpload, readFileFromR2, withStatusSidecars,
  type PresignedUpload,
} from '@/lib/storage/r2';
import { AssetRefusedError, inspectAsset } from './inspect';

const UPLOAD_MINUTES = 15;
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

const uploadKey = (uploadId: string) => `uploads/${uploadId}`;

type Sql = ReturnType<typeof getNeonSql>;
const lockHash = (sql: Sql, sha256: string) =>
  sql`SELECT pg_advisory_xact_lock(hashtextextended('asset-blob:' || ${sha256}, 0))`;

/** What a person stores: each distinct file once, plus uploads in progress. */
const usedBytes = (sql: Sql, userId: string) => sql`
  (SELECT COALESCE(SUM(byte_size), 0) FROM asset_blobs WHERE id IN (
    SELECT pa.blob_id FROM project_assets pa JOIN projects p ON p.id = pa.project_id
    WHERE p.user_id = ${userId}::uuid AND pa.origin <> 'remix'
  )) + (SELECT COALESCE(SUM(byte_size), 0) FROM asset_uploads
    WHERE user_id = ${userId}::uuid AND expires_at > now())`;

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
  const results = await queryWithResilience(() => sql.transaction([
    sql`SELECT pg_advisory_xact_lock(hashtextextended('asset-quota:' || ${user.id}, 0))`,
    lockHash(sql, asset.sha256),
    // An earlier try of the same file must not count as well.
    sql`DELETE FROM asset_uploads WHERE user_id = ${user.id}::uuid
      AND (expires_at <= now() OR (project_id = ${projectId}::uuid AND asset_id = ${asset.assetId}::uuid))`,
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
        )
        AND (SELECT count(*) FROM project_assets WHERE project_id = p.id) < ${PROJECT_ASSET_LIMITS.filesPerProject}
      ON CONFLICT (project_id, asset_id) DO NOTHING`,
    sql`
      SELECT EXISTS (SELECT 1 FROM projects WHERE id = ${projectId}::uuid AND user_id = ${user.id}::uuid) AS found,
        EXISTS (SELECT 1 FROM project_assets pa JOIN projects p ON p.id = pa.project_id
          WHERE pa.project_id = ${projectId}::uuid AND pa.asset_id = ${asset.assetId}::uuid
            AND p.user_id = ${user.id}::uuid) AS stored,
        (SELECT count(*) FROM project_assets WHERE project_id = ${projectId}::uuid)
          + (SELECT count(*) FROM asset_uploads WHERE project_id = ${projectId}::uuid AND expires_at > now()) AS files,
        ${usedBytes(sql, user.id)} AS used`,
    sql`
      INSERT INTO asset_uploads (id, user_id, project_id, asset_id, kind, name, sha256, byte_size, expires_at)
      SELECT ${uploadId}::uuid, p.user_id, p.id, ${asset.assetId}::uuid, ${asset.kind}, ${asset.name},
        ${asset.sha256}, ${asset.byteSize}::bigint, now() + ${UPLOAD_MINUTES} * interval '1 minute'
      FROM projects p
      WHERE p.id = ${projectId}::uuid AND p.user_id = ${user.id}::uuid
        AND NOT EXISTS (SELECT 1 FROM project_assets
          WHERE project_id = p.id AND asset_id = ${asset.assetId}::uuid)
        AND (SELECT count(*) FROM project_assets WHERE project_id = p.id)
          + (SELECT count(*) FROM asset_uploads WHERE project_id = p.id) < ${PROJECT_ASSET_LIMITS.filesPerProject}
        AND ${usedBytes(sql, user.id)} + ${asset.byteSize}::bigint <= ${limitBytes}::bigint
      RETURNING id`,
  ]), { maxAttempts: 1 });
  const [state] = results[4];
  if (!state.found) return { status: 'not_found' };
  if (state.stored) return { status: 'stored' };
  if (results[5].length > 0) {
    return { status: 'upload', uploadId, upload: await presignUpload(uploadKey(uploadId), asset) };
  }
  if (Number(state.files) >= PROJECT_ASSET_LIMITS.filesPerProject) return { status: 'too_many_files' };
  return { status: 'over_quota', usedBytes: Number(state.used), limitBytes };
}

/**
 * Check an uploaded file and make it part of the project.
 * @returns False when there is no such upload, or its bytes never arrived.
 * @throws {AssetRefusedError} When the file may not be stored. Nothing of it is kept.
 */
export async function completeAssetUpload(userId: string, projectId: string, uploadId: string): Promise<boolean> {
  const sql = getNeonSql();
  const [upload] = await queryWithResilience(() => sql`
    SELECT kind, sha256, byte_size FROM asset_uploads
    WHERE id = ${uploadId}::uuid AND user_id = ${userId}::uuid AND project_id = ${projectId}::uuid
      AND expires_at > now()`);
  if (!upload) return false;
  const sha256 = upload.sha256 as string;
  const from = uploadKey(uploadId);
  const file = await readFileFromR2(from, PROJECT_ASSET_LIMITS.fileBytes);
  if (!file) return false;

  let contentType: string;
  try {
    // The reservation was for this size, and the hash decides whose content it joins.
    if (file.bytes.length !== Number(upload.byte_size) ||
        createHash('sha256').update(file.bytes).digest('hex') !== sha256) {
      throw new AssetRefusedError('The file changed while it was uploaded. Try again.');
    }
    contentType = inspectAsset(upload.kind as ProjectAssetKind, file.bytes);
  } catch (error) {
    await queryWithResilience(() => sql`DELETE FROM asset_uploads WHERE id = ${uploadId}::uuid`);
    await deleteManyFromR2(withStatusSidecars([from]));
    throw error;
  }

  const blobId = randomUUID();
  const objectKey = `blobs/${sha256}/${blobId}`;
  await queryWithResilience(() => sql`
    INSERT INTO asset_blobs (id, sha256, byte_size, content_type, object_key, deleting_at)
    VALUES (${blobId}::uuid, ${sha256}, ${file.bytes.length}::bigint, ${contentType}, ${objectKey}, now())`);
  await copyInR2(from, objectKey, file.etag, contentType);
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
    sql`DELETE FROM asset_uploads WHERE id = ${uploadId}::uuid RETURNING id`,
  ]));
  // Unused when the content was stored already, or the project went in the meantime.
  await releaseAssetBlobs([blobId]);
  await deleteManyFromR2(withStatusSidecars([from]));
  return results[3].length > 0;
}

/** @returns The project's files, or null when it is not this person's. */
export async function listProjectAssets(userId: string, projectId: string): Promise<StoredAsset[] | null> {
  const sql = getNeonSql();
  const rows = await queryWithResilience(() => sql`
    SELECT pa.asset_id, pa.kind, pa.name, b.byte_size, b.object_key
    FROM projects p
    LEFT JOIN project_assets pa ON pa.project_id = p.id
    LEFT JOIN asset_blobs b ON b.id = pa.blob_id
    WHERE p.id = ${projectId}::uuid AND p.user_id = ${userId}::uuid
    ORDER BY pa.created_at`);
  if (rows.length === 0) return null;
  return Promise.all(rows.filter((row) => row.asset_id !== null).map(async (row) => ({
    assetId: row.asset_id as string,
    kind: row.kind as ProjectAssetKind,
    name: row.name as string,
    byteSize: Number(row.byte_size),
    url: await getSignedDownloadUrl(row.object_key as string, DOWNLOAD_SECONDS),
  })));
}

/** Delete what was uploaded for these unfinished uploads. Never throws. */
export async function deleteUploadObjects(uploadIds: string[]): Promise<void> {
  // An expired upload is deleted by the bucket's own rule, so a failure here is not recorded.
  if (uploadIds.length > 0) await deleteManyFromR2(withStatusSidecars(uploadIds.map(uploadKey)));
}

/**
 * Delete each of these blobs that no project uses. Call it after the rows that used them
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
    // In one order, so that two of these cannot wait for each other.
    sql`
      SELECT pg_advisory_xact_lock(hashtextextended('asset-blob:' || sha256, 0)) FROM (
        SELECT DISTINCT sha256 FROM asset_blobs
        WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${ids}::jsonb))
        ORDER BY sha256
      ) hashes`,
    sql`
      UPDATE asset_blobs b SET deleting_at = COALESCE(b.deleting_at, now())
      WHERE b.id IN (SELECT value::uuid FROM jsonb_array_elements_text(${ids}::jsonb))
        AND NOT EXISTS (SELECT 1 FROM project_assets WHERE blob_id = b.id)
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
  await queryWithResilience(() => sql`
    DELETE FROM asset_blobs WHERE deleting_at IS NOT NULL
      AND id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(deleted.map((row) => row.id))}::jsonb))`);
}
