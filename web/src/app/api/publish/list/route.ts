import { NextResponse } from 'next/server';
import { authenticateClerkSession } from '@/lib/auth/api-auth';
import { getUserByClerkId } from '@/lib/auth/user-service';
import { getDb, queryWithResilience } from '@/lib/db/client';
import { gameTags, publishedGames } from '@/lib/db/schema';
import { eq, desc, inArray } from 'drizzle-orm';
import { rateLimit, rateLimitResponse } from '@/lib/rateLimit';
import { withEgressGuard } from '@/lib/security/egressGuard';

async function GET_impl() {
  const session = await authenticateClerkSession();
  if (!session.ok) return session.response;
  const clerkId = session.clerkId;

  const rl = await rateLimit(`user:publish-list:${clerkId}`, 30, 60_000);
  if (!rl.allowed) return rateLimitResponse(rl.remaining, rl.resetAt);

  const user = await getUserByClerkId(clerkId);
  if (!user) return NextResponse.json({ publications: [] });

  const publications = await queryWithResilience(() => getDb().select({
    id: publishedGames.id,
    projectId: publishedGames.projectId,
    slug: publishedGames.slug,
    title: publishedGames.title,
    description: publishedGames.description,
    status: publishedGames.status,
    version: publishedGames.version,
    url: publishedGames.cdnUrl,
    createdAt: publishedGames.createdAt,
    updatedAt: publishedGames.updatedAt,
  })
    .from(publishedGames)
    .where(eq(publishedGames.userId, user.id))
    .orderBy(desc(publishedGames.updatedAt)));

  const tags = publications.length === 0 ? [] : await queryWithResilience(() => getDb()
    .select({ gameId: gameTags.gameId, tag: gameTags.tag })
    .from(gameTags).where(inArray(gameTags.gameId, publications.map(({ id }) => id))));

  return NextResponse.json({
    publications: publications.map(p => ({
      id: p.id,
      projectId: p.projectId,
      slug: p.slug,
      title: p.title,
      description: p.description,
      tags: tags.filter(({ gameId }) => gameId === p.id).map(({ tag }) => tag),
      status: p.status,
      version: p.version,
      // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank stored publish URL is unset; falls back to the canonical /play route
      url: p.url || `/play/${clerkId}/${p.slug}`,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    })),
  });
}

// Egress guard (#9736): every response this route returns leaves through the
// one redaction chokepoint. See `src/lib/security/egressGuard.ts`.
export const GET = withEgressGuard(GET_impl);
