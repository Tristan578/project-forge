import { NextRequest, NextResponse } from 'next/server';
import { authenticateClerkSession } from '@/lib/auth/api-auth';
import { getUserByClerkId } from '@/lib/auth/user-service';
import { getDb, queryWithResilience } from '@/lib/db/client';
import { publishedGames } from '@/lib/db/schema';
import { eq, and, ne } from 'drizzle-orm';
import { rateLimit, rateLimitResponse } from '@/lib/rateLimit';
import { freeLink, isReservedLink, isValidLink, linkFromTitle } from '@/lib/publishing/gameLink';
import { withEgressGuard } from '@/lib/security/egressGuard';

async function GET_impl(request: NextRequest) {
  const session = await authenticateClerkSession();
  if (!session.ok) return session.response;

  const rl = await rateLimit(`user:publish-check-slug:${session.clerkId}`, 30, 60_000);
  if (!rl.allowed) return rateLimitResponse(rl.remaining, rl.resetAt);

  const slug = request.nextUrl.searchParams.get('slug');
  if (!slug) return NextResponse.json({ available: false });
  const projectId = request.nextUrl.searchParams.get('projectId');
  const answer = (available: boolean, more: object = {}) => NextResponse.json({ available, address: `/play/${session.clerkId}/${slug}`, ...more });

  const user = await getUserByClerkId(session.clerkId);
  // A game that is not public any more does not keep its link.
  const games = user ? await queryWithResilience(() => getDb()
    .select({ slug: publishedGames.slug, projectId: publishedGames.projectId })
    .from(publishedGames)
    .where(and(eq(publishedGames.userId, user.id), ne(publishedGames.status, 'unpublished')))) : [];

  const holder = games.find((game) => game.slug === slug);
  if (holder && holder.projectId === projectId) return answer(true, { isThisGame: true });
  if (isValidLink(slug) && !holder && !isReservedLink(slug)) return answer(true);
  return answer(false, { suggestion: freeLink(linkFromTitle(slug), new Set(games.map((game) => game.slug))) });
}

// Egress guard (#9736): every response this route returns leaves through the
// one redaction chokepoint. See `src/lib/security/egressGuard.ts`.
export const GET = withEgressGuard(GET_impl);
