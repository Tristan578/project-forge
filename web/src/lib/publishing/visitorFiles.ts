/** What a visitor may load of a published game (#10654). */
import 'server-only';
import { getNeonSql, queryWithResilience } from '@/lib/db/client';
import type { ProjectAssetKind } from '@/lib/config/projectAssets';
import { getSignedDownloadUrl } from '@/lib/storage/r2';

/** An answer signs no more than this. Anyone may ask, and a slow visitor could not use more in time. */
export const FILES_PER_PAGE = 100;
/** Also how long the files of a game can be loaded after it is taken down. */
const VISITOR_SECONDS = 5 * 60;

export interface VisitorFile {
  id: string;
  kind: ProjectAssetKind;
  contentType: string;
  size: number;
  /** Lasts 5 minutes. */
  url: string;
}

export type VisitorFiles =
  | { status: 'not_found' }
  /** The game was published again since. */
  | { status: 'other_version' }
  /** `next` is where the next page begins, or null after the last one. */
  | { status: 'ok'; files: VisitorFile[]; next: string | null };

/**
 * One query answers whether the game is public, which version it is and which files it has,
 * so that none of them can change in between.
 *
 * @param after The last id of the page before.
 */
export async function filesForVisitor(
  clerkId: string, slug: string, version: number, after: string | null,
): Promise<VisitorFiles> {
  const sql = getNeonSql();
  const rows = await queryWithResilience(() => sql`
    SELECT g.version, file.* FROM users u
    JOIN published_games g ON g.user_id = u.id AND g.slug = ${slug} AND g.status = 'published'
    LEFT JOIN LATERAL (
      SELECT ga.asset_id, ga.kind, b.content_type, b.byte_size, b.object_key
      FROM published_game_assets ga JOIN asset_blobs b ON b.id = ga.blob_id
      WHERE ga.game_id = g.id AND g.version = ${version}
        AND (${after}::uuid IS NULL OR ga.asset_id > ${after}::uuid)
      ORDER BY ga.asset_id LIMIT ${FILES_PER_PAGE + 1}
    ) file ON true
    WHERE u.clerk_id = ${clerkId}
    ORDER BY file.asset_id`);
  if (rows.length === 0) return { status: 'not_found' };
  if (Number(rows[0].version) !== version) return { status: 'other_version' };
  // A game without files is one row without one.
  const found = rows.filter((row) => row.asset_id !== null);
  const page = found.slice(0, FILES_PER_PAGE);
  return {
    status: 'ok',
    files: await Promise.all(page.map(async (row) => ({
      id: row.asset_id as string,
      kind: row.kind as ProjectAssetKind,
      contentType: row.content_type as string,
      size: Number(row.byte_size),
      url: await getSignedDownloadUrl(row.object_key as string, VISITOR_SECONDS),
    }))),
    next: found.length > FILES_PER_PAGE ? page.at(-1)!.asset_id as string : null,
  };
}
