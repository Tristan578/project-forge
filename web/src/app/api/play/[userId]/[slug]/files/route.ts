import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError, internalError } from '@/lib/api/errors';
import { captureException } from '@/lib/monitoring/sentry-server';
import { isFileId } from '@/lib/publishing/sceneFileIds';
import { filesForVisitor } from '@/lib/publishing/visitorFiles';
import { rateLimitPublicRoute } from '@/lib/rateLimit';
import { withEgressGuard } from '@/lib/security/egressGuard';

export const dynamic = 'force-dynamic';

const HEADERS = { 'Cache-Control': 'private, no-store' };
/** As in the route of the game itself. */
const UNSAFE_SEGMENT = /[/\\%\p{Cc}]/u;
const query = z.object({
  // Required: without it, an old scene could get the files of a newer one.
  version: z.string().regex(/^[1-9]\d{0,8}$/).transform(Number),
  after: z.string().refine(isFileId).nullable(),
});

/**
 * GET /api/play/[userId]/[slug]/files?version=N[&after=ID]
 *
 * The files of a published game, for anyone who may play it, 100 at a time. `next` is the
 * `after` of the next page. Public like the game (`buildPublicRoutes()` in `src/proxy.ts`).
 * A request names no file, so there is no way to ask for one that the game does not have.
 */
async function GET_impl(req: NextRequest, { params }: { params: Promise<{ userId: string; slug: string }> }) {
  // Per address, which a whole school or office can share.
  const limited = await rateLimitPublicRoute(req, 'play-files', 300, 5 * 60 * 1000);
  if (limited) return limited;
  const notFound = () => NextResponse.json({ error: 'Game not found' }, { status: 404, headers: HEADERS });
  const { userId: clerkId, slug } = await params;
  if (UNSAFE_SEGMENT.test(clerkId) || UNSAFE_SEGMENT.test(slug)) return notFound();
  const asked = query.safeParse({
    version: req.nextUrl.searchParams.get('version') ?? '', after: req.nextUrl.searchParams.get('after'),
  });
  if (!asked.success) return apiError(400, 'A version of the game is needed.', 'VERSION_NEEDED');
  try {
    const result = await filesForVisitor(clerkId, slug, asked.data.version, asked.data.after);
    switch (result.status) {
      case 'not_found':
        return notFound();
      case 'other_version':
        return NextResponse.json(
          { error: 'This game has been published again. Load it again.', code: 'OTHER_VERSION' }, { status: 409, headers: HEADERS });
      default:
        return NextResponse.json({ files: result.files, next: result.next }, { headers: HEADERS });
    }
  } catch (error) {
    captureException(error, { route: '/api/play/[userId]/[slug]/files' });
    return internalError();
  }
}

// Egress guard (#9736): every response this route returns leaves through the
// one redaction chokepoint. See `src/lib/security/egressGuard.ts`.
export const GET = withEgressGuard(GET_impl);
