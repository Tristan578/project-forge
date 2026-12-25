/**
 * Which files of a project a published game consists of, and which it lacks (#10654).
 * Spec: `specs/2026-12-24-published-game-files.md`.
 */
import 'server-only';
import { getNeonSql, queryWithResilience } from '@/lib/db/client';
import { toPlayerScene } from '@/lib/security/sceneForOthers';

/** A file that the scene uses and nobody has stored. The name is for the creator only. */
export interface MissingFile { id: string; name: string }

export interface GameFiles {
  /** For `commitPublication`. */
  files: { assetId: string; blobId: string }[];
  missing: MissingFile[];
  /** What a visitor downloads: each distinct content once. */
  bytes: number;
}

type Fields = Record<string, unknown>;
const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;
const isUuid = (id: string) => id.length === 36 && id.search(UUID) === 0;
const fields = (value: unknown): Fields => (typeof value === 'object' && value !== null ? value as Fields : {});
const text = (value: unknown, otherwise: string) => (typeof value === 'string' && value !== '' ? value.slice(0, 255) : otherwise);

/**
 * Every id in what a visitor gets of the scene, in lower case. Scripts hold the ids of
 * sounds inside their text, so this looks at the text and not at the values.
 */
export function idsForVisitors(scene: Fields): ReadonlySet<string> {
  return new Set(JSON.stringify(toPlayerScene(scene)).toLowerCase().match(UUID));
}

/**
 * The files that the scene says it has, by id in lower case, as `sceneFiles` in the editor
 * does. Any other id in a scene can be an object.
 */
export function filesNamedIn(scene: Fields): ReadonlyMap<string, string> {
  const named = new Map<string, string>();
  const add = (id: unknown, name: string) => {
    const known = typeof id === 'string' ? id.toLowerCase() : '';
    if (isUuid(known) && !named.has(known)) named.set(known, name);
  };
  for (const [id, asset] of Object.entries(fields(scene.assets))) add(id, text(fields(asset).name, 'A file'));
  for (const tileset of Object.values(fields(scene.tilesets))) add(fields(tileset).assetId, text(fields(tileset).name, 'Tileset'));
  add(fields(scene.environment).skyboxAssetId, 'Sky image');
  return named;
}

/** @param scene The scene to publish, with everything that a visitor does not get. */
export async function filesOfGame(projectId: string, scene: Fields): Promise<GameFiles> {
  const used = idsForVisitors(scene);
  const sql = getNeonSql();
  const rows = used.size === 0 ? [] : await queryWithResilience(() => sql`
    SELECT pa.asset_id, pa.blob_id, b.byte_size FROM project_assets pa JOIN asset_blobs b ON b.id = pa.blob_id
    WHERE pa.project_id = ${projectId}::uuid`);
  const stored = rows.filter((row) => used.has(row.asset_id as string));
  const storedIds = new Set(stored.map((row) => row.asset_id));
  const sizes = new Map(stored.map((row) => [row.blob_id, Number(row.byte_size)]));
  return {
    files: stored.map((row) => ({ assetId: row.asset_id as string, blobId: row.blob_id as string })),
    missing: [...filesNamedIn(scene)].filter(([id]) => used.has(id) && !storedIds.has(id)).map(([id, name]) => ({ id, name })),
    bytes: [...sizes.values()].reduce((sum, size) => sum + size, 0),
  };
}
