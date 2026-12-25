/**
 * Which files of a project a published game consists of, and which it lacks (#10654).
 * Spec: `specs/2026-12-24-published-game-files.md`.
 */
import 'server-only';
import { getNeonSql, queryWithResilience } from '@/lib/db/client';
import { filesNamedIn, idsForVisitors } from './sceneFileIds';

/** A file that the scene uses and nobody has stored. The name is for the creator only. */
export interface MissingFile { id: string; name: string }

export interface GameFiles {
  /** For `commitPublication`. */
  files: { assetId: string; blobId: string }[];
  missing: MissingFile[];
  /** What a visitor downloads: each distinct content once. */
  bytes: number;
}

/** @param scenes All scenes of the game, with everything that a visitor does not get. */
export async function filesOfGame(projectId: string, scenes: readonly Record<string, unknown>[]): Promise<GameFiles> {
  const used = idsForVisitors(scenes);
  const sql = getNeonSql();
  const rows = used.size === 0 ? [] : await queryWithResilience(() => sql`
    SELECT pa.asset_id, pa.blob_id, b.byte_size FROM project_assets pa JOIN asset_blobs b ON b.id = pa.blob_id
    WHERE pa.project_id = ${projectId}::uuid`);
  const stored = rows.filter((row) => used.has(row.asset_id as string));
  const storedIds = new Set(stored.map((row) => row.asset_id));
  const sizes = new Map(stored.map((row) => [row.blob_id, Number(row.byte_size)]));
  return {
    files: stored.map((row) => ({ assetId: row.asset_id as string, blobId: row.blob_id as string })),
    missing: [...filesNamedIn(scenes)].filter(([id]) => used.has(id) && !storedIds.has(id)).map(([id, name]) => ({ id, name })),
    bytes: [...sizes.values()].reduce((sum, size) => sum + size, 0),
  };
}
