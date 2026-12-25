/** Request authentication, security headers, and pre-stream published-game 404 handling. */
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { loadPublishedGameMetadata } from '@/lib/play/gameMetadata';
import { gameNotFoundResponse, gameUnavailableResponse } from '@/lib/play/notFoundDocument';
import { stripNeverCarriedParams } from '@/lib/navigation/authRoutes';
import {
  buildPlayContentSecurityPolicy,
  isPlayPath,
  playCspOptionsFromEnv,
} from '@/lib/security/csp';

/**
 * Allowed origins for API requests in production.
 * In development, allow localhost variants.
 * @param env Environment used to derive deployment-specific origins.
 * @returns Allowed CORS origin strings.
 */
export function allowedOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  return env.NODE_ENV === 'production'
    ? [
        'https://spawnforge.ai',
        'https://www.spawnforge.ai',
        ...(env.STAGING_URL ? [env.STAGING_URL] : []),
      ]
    : [
        'http://localhost:3000',
        'http://127.0.0.1:3000',
        'http://localhost:3001',
      ];
}

const ALLOWED_ORIGINS = allowedOrigins();

/**
 * Origins whose Clerk session tokens this deployment accepts — Clerk's
 * `authorizedParties`, checked against the token's `azp` claim on every
 * request (#9630). Without it a session token minted for ANOTHER Clerk-hosted
 * origin replays here. The list is the CORS allow-list plus whatever Vercel
 * says this deployment is served as, so preview and branch deployments (which
 * sign in on their own `*.vercel.app` origin) keep working. `@clerk/backend`
 * 3.11.1+ rejects a token whose `azp` is missing or empty once this is set.
 * @param env Environment with production and preview deployment origins.
 * @returns Origins accepted in Clerk session authorized-party claims.
 */
export function buildAuthorizedParties(env: NodeJS.ProcessEnv = process.env): string[] {
  const parties = new Set<string>(allowedOrigins(env));
  for (const host of [env.VERCEL_URL, env.VERCEL_BRANCH_URL, env.VERCEL_PROJECT_PRODUCTION_URL]) {
    if (host) parties.add(`https://${host.replace(/^https?:\/\//, '')}`);
  }
  return [...parties];
}

/**
 * Shared CORS + security header logic.
 */
function handleCors(req: NextRequest): NextResponse | null {
  const origin = req.headers.get('origin');
  const { pathname } = req.nextUrl;

  if (pathname.startsWith('/api/')) {
    const isAllowedOrigin =
      !origin ||
      ALLOWED_ORIGINS.includes(origin) ||
      (process.env.NODE_ENV === 'development' && (() => {
        try {
          const u = new URL(origin);
          return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname.endsWith('.localhost');
        } catch { return false; }
      })());

    if (!isAllowedOrigin) {
      return NextResponse.json({ error: 'Origin not allowed' }, { status: 403 });
    }

    if (req.method === 'OPTIONS') {
      return new NextResponse(null, {
        status: 204,
        headers: {
          // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank Origin header is unset; falls back to the wildcard CORS default
          'Access-Control-Allow-Origin': origin || '*',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization',
          'Access-Control-Max-Age': '86400',
        },
      });
    }
  }

  return null;
}

/**
 * Request headers a client must never be able to supply — see {@link startResponse}.
 *
 * `content-security-policy-report-only` is on this list because Next.js reads the
 * nonce from EITHER CSP header (`app-render.js`: `headers['content-security-policy']
 * || headers['content-security-policy-report-only']`). Stripping only the enforcing
 * one would let a caller smuggle a nonce of their choosing through the report-only
 * variant and have Next stamp it onto every framework script.
 */
const CLIENT_SPOOFABLE_HEADERS = [
  'x-nonce',
  'content-security-policy',
  'content-security-policy-report-only',
] as const;

/**
 * Create the `NextResponse.next()` that every non-short-circuiting path returns,
 * applying the per-request CSP nonce on `/play` (PF-1018, #9038).
 *
 * ## Why the nonce is set here and not in `next.config.ts`
 *
 * A static `headers()` rule cannot carry a per-request value. `/play` previously
 * got a policy with neither a nonce nor `'unsafe-inline'`, which blocked all of
 * Next.js's inline hydration bootstrap and left every published game blank. The
 * proxy is the only place that can mint a nonce per request.
 *
 * Both layers write `Content-Security-Policy` on `/play` and WHICH ONE THE
 * BROWSER SEES IS NOT VERIFIED on Vercel — see the "two writers" section of
 * `lib/security/csp.ts` for what is and is not known. Treat the nonce here as
 * hardening that may or may not be the effective policy, never as a proven
 * removal of `'unsafe-inline'` from `/play`. The bound that IS guaranteed: the
 * static fallback is the same site-wide policy every other page already ships,
 * so the worst case is parity, not a regression, and the blank-page failure
 * above cannot recur under either writer.
 *
 * The nonce is written to the forwarded REQUEST as both `x-nonce` (read by page
 * code to nonce its own inline `<script>`) and `Content-Security-Policy` (read
 * by Next.js, which stamps the nonce onto its framework and bootstrap scripts).
 *
 * Both of those headers are stripped from client-supplied input on every path
 * the proxy runs on, not just `/play` — otherwise a caller could hand the app a
 * nonce of their choosing. The `config.matcher` below excludes only TOP-LEVEL
 * extension-suffixed paths (the files in public/), so a user-chosen game slug
 * ending in `.html`/`.js` (a legal `[slug]` match that renders a real HTML
 * document) still runs the proxy; the explicit `/play/:path*` entry there
 * guarantees it independently, so every `/play` URL is stripped and
 * nonce-stamped. The strip is defense-in-depth regardless: a browser cannot be
 * induced to send a custom `Content-Security-Policy` request header cross-origin.
 *
 * Requests carrying neither header (i.e. all normal traffic outside `/play`)
 * skip the rewrite entirely rather than pay for a header copy.
 */
function startResponse(req: NextRequest): NextResponse {
  const isPlay = isPlayPath(req.nextUrl.pathname);
  const hasSpoofed = CLIENT_SPOOFABLE_HEADERS.some((h) => req.headers.has(h));
  if (!isPlay && !hasSpoofed) return NextResponse.next();

  const requestHeaders = new Headers(req.headers);
  for (const header of CLIENT_SPOOFABLE_HEADERS) requestHeaders.delete(header);
  if (!isPlay) return NextResponse.next({ request: { headers: requestHeaders } });

  // `btoa`, not `Buffer` — this runs in the Edge runtime, where a bare global
  // `Buffer` is NOT guaranteed. Next's Edge sandbox only exposes Buffer through
  // the `node:buffer` NativeModuleMap; the bare global came from a webpack
  // `ProvidePlugin` that Turbopack (the Next 16 production default) never runs.
  // A ReferenceError here would 500 every published game, so use the primitive
  // the Edge runtime actually documents. `randomUUID()` is ASCII, so `btoa` is
  // safe on it without a latin1 conversion step.
  const nonce = btoa(crypto.randomUUID());
  // Spread the shared env derivation rather than re-listing the fields: the
  // static rule in `next.config.ts` builds its policy from the same call, so the
  // nonce is provably the ONLY difference between the two writers of this header.
  const csp = buildPlayContentSecurityPolicy({ ...playCspOptionsFromEnv(), nonce });
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('content-security-policy', csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', csp);
  return response;
}

function addSecurityHeaders(response: NextResponse, req: NextRequest): NextResponse {
  const origin = req.headers.get('origin');
  const { pathname } = req.nextUrl;

  if (pathname.startsWith('/api/') && origin) {
    response.headers.set('Access-Control-Allow-Origin', origin);
    response.headers.set('Access-Control-Allow-Credentials', 'true');
  }

  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('X-XSS-Protection', '1; mode=block');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

  return response;
}

/**
 * Non-Clerk passthrough middleware for CI/E2E.
 * Applies CORS + security headers but skips authentication.
 *
 * Exported for the same reason as {@link applyAuthDecision}: this is the branch
 * `buildProxy()` selects whenever Clerk keys are absent or malformed, which is
 * exactly the configuration the DB-less E2E gate runs under. Reaching it through
 * the live `proxy` export is impossible in unit tests (the key check runs once at
 * module load), so without a direct export the `/play` nonce would be proven only
 * on the Clerk path and could silently regress on the one CI actually exercises.
 * @param req Incoming request in the credential-free proxy branch.
 * @returns CORS short circuit or nonce/security-stamped passthrough.
 */
export function passthroughMiddleware(req: NextRequest): NextResponse {
  const corsResponse = handleCors(req);
  if (corsResponse) return corsResponse;
  return addSecurityHeaders(startResponse(req), req);
}

/**
 * Public (unauthenticated) route patterns for the Clerk proxy, in Clerk
 * `createRouteMatcher` glob syntax.
 *
 * Exported so the proxy's public-vs-protected decision can be unit-tested
 * against the REAL Clerk matcher (see `proxy.test.ts`) instead of grepping the
 * source. A substring check over the source can't tell a live pattern from one
 * buried in a comment, and — worse — can't catch a missing `(.*)` that would
 * silently stop a subpath like `/api/cron/health-monitor` from matching while
 * the bare `/api/cron` string still appears in the file.
 *
 * `includeDev` adds the `/dev` auth-bypass route. It is only ever true outside
 * production: in production the `/dev` editor requires authentication like any
 * other editor route, to prevent unauthenticated access to the full editor UI
 * (#7915).
 * @param options Whether to include the development editor auth bypass.
 * @returns Exact public routes and explicitly allowed subtrees.
 */
export function buildPublicRoutes({ includeDev }: { includeDev: boolean }): string[] {
  const publicRoutes = [
    '/',
    '/sign-in',
    '/sign-in/(.*)',
    '/sign-up',
    '/sign-up/(.*)',
    '/api/auth/webhook',
    '/api/auth/webhook/(.*)',
    '/api/stripe/webhook',
    '/api/stripe/webhook/(.*)',
    // Two patterns rather than a bare `/pricing`: the segment also owns
    // `/pricing/opengraph-image`, which crawlers and link unfurlers fetch
    // without a session. See the note on the `/docs` entry below for why this
    // is `'/pricing' + '/pricing/(.*)'` and not `'/pricing(.*)'`.
    '/pricing',
    '/pricing/(.*)',
    '/play',
    '/play/(.*)',
    // The request that loads a published game into the page above (#10560).
    // Two named segments, never `/api/play/(.*)`: remixing writes to the
    // caller's account and sits one segment deeper, with the leaderboard.
    // `proxy.test.ts` walks the route files and fails if a second route under
    // /api/play ever matches this shape.
    '/api/play/:userId/:slug',
    // The files of the same game, for the same visitors (#10654).
    '/api/play/:userId/:slug/files',
    '/terms',
    '/terms/(.*)',
    '/privacy',
    '/privacy/(.*)',
    '/community',
    '/community/(.*)',
    '/api/community',
    '/api/community/(.*)',
    // Public waitlist capture: the /sign-up page's form posts here WITHOUT a
    // Clerk session — the page exists precisely for unauthenticated visitors.
    // The route self-enforces its abuse controls (IP rate limit + honeypot +
    // idempotent insert), none of which are reachable if the proxy 401s the
    // request first (#8730).
    '/api/waitlist',
    '/api/waitlist/(.*)',
    '/api/docs',
    '/api/docs/(.*)',
    '/api-docs',
    '/api-docs/(.*)',
    '/api/openapi',
    '/api/openapi/(.*)',
    '/api/health',
    '/api/health/(.*)',
    '/api/status',
    '/api/status/(.*)',
    // Vercel Cron jobs (e.g. /api/cron/health-monitor, vercel.ts config.crons) carry
    // only a CRON_SECRET bearer token, no Clerk session. The routes enforce that
    // secret themselves (see the cron-self-enforcement guard in proxy.test.ts),
    // so they must bypass the Clerk proxy or the scheduled call 401s before its
    // own auth check runs (#8605).
    '/api/cron',
    '/api/cron/(.*)',
    '/api/sentry',
    '/api/sentry/(.*)',
    // Sentry's Next.js tunnelRoute is configured to this path in next.config.ts.
    '/monitoring',
    '/monitoring/(.*)',
    '/llms.txt',
    '/llms-full.txt',
    '/faq',
    '/faq/(.*)',
    '/about',
    '/about/(.*)',
    '/compare',
    '/compare/(.*)',
    '/use-cases',
    '/use-cases/(.*)',
    '/changelog',
    '/changelog/(.*)',
    '/blog',
    '/blog/(.*)',
    // Public PAGE routes that shipped without a matching entry here (#9060).
    // Each one renders for anonymous visitors by design, and each was being
    // bounced to /sign-in instead.
    //
    // Each is declared as an exact path PLUS a `/(.*)` subtree, never as a bare
    // `X(.*)`. Clerk's `createRouteMatcher` vendors its own pathToRegexp (NOT
    // the tree's path-to-regexp 8.x, which rejects `(.*)` outright), and there
    // `(.*)` is a plain SUFFIX wildcard with no path-segment boundary. Measured:
    // `/health(.*)` matches `/healthz`, `/health-internal` and
    // `/healthcheck-admin`; `/docs(.*)` matches `/docsecret`. So the bare form
    // would silently exempt any future sibling route that merely shares a
    // prefix — an auth hole opened by a spelling, not by a decision. The
    // two-pattern form returns false for every one of those while still
    // matching the route and its real subtree.
    '/docs',
    '/docs/(.*)',
    // The status dashboard. Gating a status page behind a session defeats its
    // purpose, so it is public; its outbound fan-out is bounded in the page
    // itself (see web/src/app/health/page.tsx), not by auth.
    '/health',
    '/health/(.*)',
    // Crawler and unfurler surfaces. `.txt` and `.xml` are NOT in the matcher's
    // static-extension exclusion list below, so these genuinely reach Clerk and
    // genuinely need listing — that is why `/llms.txt` is already here.
    '/robots.txt',
    '/sitemap.xml',
    '/opengraph-image',
    '/opengraph-image/(.*)',
  ];
  if (includeDev) {
    publicRoutes.push('/dev', '/dev/(.*)');
  }
  return publicRoutes;
}

/**
 * First path segments of the PAGE routes that require a session.
 *
 * The proxy used to treat every path that was not in {@link buildPublicRoutes}
 * as protected. That included paths no route serves, so `/refunds` and
 * `/contact` answered a 307 to sign-in instead of the site's 404 page: a
 * crawler indexed a sign-in redirect, and a visitor following a stale link was
 * asked to log in to read a page that does not exist.
 *
 * So pages are now protected by an explicit list, and anything that is neither
 * public nor listed here falls through to Next.js, which renders `not-found.tsx`
 * with status 404 (or the real page, if one exists). API paths stay default-deny
 * (see {@link requiresAuthentication}).
 *
 * What stops a NEW authenticated page from going public by omission is
 * `proxy.test.ts` → "classifies every top-level app route": it walks `src/app`
 * and fails on any top-level segment that is neither matched by
 * `buildPublicRoutes()` nor listed here. Each listed page also redirects an
 * anonymous request itself (`safeAuth()` + `redirect('/sign-in')`), except the
 * editor shell, whose data comes only from protected API routes.
 *
 * `dev` is protected only in production, mirroring `includeDev` in
 * {@link buildPublicRoutes} (#7915).
 * @param options Whether the development editor auth bypass is in effect.
 * @returns Lower-case first path segments whose pages require a session.
 */
export function buildProtectedPageSegments({ includeDev }: { includeDev: boolean }): string[] {
  const segments = ['dashboard', 'editor', 'settings', 'admin'];
  if (!includeDev) segments.push('dev');
  return segments;
}

/**
 * Decode a pathname into its non-empty, lower-cased segments, or `null` when it
 * carries malformed percent-encoding. Decoding and lower-casing make the check
 * a superset of what Next.js routes: `/%65ditor/x` and `/Editor` are both
 * treated as the editor, never as an unknown path.
 */
function decodedSegments(pathname: string): string[] | null {
  try {
    return pathname
      .split('/')
      .filter((s) => s !== '')
      .map((s) => decodeURIComponent(s).toLowerCase());
  } catch {
    return null;
  }
}

/**
 * Whether a request needs a Clerk session before it may proceed.
 *
 * - Public routes ({@link buildPublicRoutes}) never do.
 * - API paths (`/api` and below) always do otherwise: an unknown API path
 *   still answers 401, so an API client can never mistake a missing session
 *   for a missing endpoint.
 * - Pages do only when their first segment is in `protectedPageSegments`.
 *   Every other page path, including one no route serves, falls through to
 *   Next.js, which answers 404 for the latter.
 * - A pathname with malformed percent-encoding fails closed (needs a session),
 *   which is what every non-public path did before.
 * @param req Incoming request.
 * @param isPublicRoute Matcher for explicitly public routes.
 * @param protectedPageSegments From {@link buildProtectedPageSegments}.
 * @returns True when an anonymous request must be refused or redirected.
 */
export function requiresAuthentication(
  req: NextRequest,
  isPublicRoute: (req: NextRequest) => boolean,
  protectedPageSegments: readonly string[],
): boolean {
  if (isPublicRoute(req)) return false;
  const segments = decodedSegments(req.nextUrl.pathname);
  if (segments === null) return true;
  const first = segments[0];
  // `/` (no segments) is matched by isPublicRoute above; fail closed if it ever is not.
  if (first === undefined) return true;
  if (first === 'api') return true;
  return protectedPageSegments.includes(first);
}

/** Minimal shape of Clerk's `auth()` result that the proxy depends on. */
type ProxyAuth = () => Promise<{
  userId: string | null;
  redirectToSignIn: (opts: { returnBackUrl: string }) => Response;
}>;

/**
 * The proxy's per-request auth decision. This is the SINGLE implementation: the
 * production clerkMiddleware callback in buildProxy() delegates straight to it, and
 * proxy.test.ts drives it directly — so the unit tests exercise the exact code that
 * runs in production, with no parallel copy that can silently diverge.
 *
 * It cannot be reached through `proxy` itself in tests: clerkMiddleware is pulled in
 * via a runtime `require()` (to keep Clerk's import-time key validation out of the
 * CI/E2E passthrough path), and the test runner cannot intercept that require to
 * stub auth. Exposing the decision as a pure function — given an `auth` result and
 * an `isPublicRoute` matcher — lets the real 401-vs-redirect logic be exercised with
 * the real Clerk route matcher and no live keys (see `proxy.test.ts`).
 * @param auth Clerk session reader and sign-in redirect provider.
 * @param req Incoming request.
 * @param isPublicRoute Matcher for explicitly public routes.
 * @param protectedPageSegments Page segments that require a session ({@link buildProtectedPageSegments}).
 * @returns CORS response, authentication failure/redirect, or secured passthrough.
 */
export async function applyAuthDecision(
  auth: ProxyAuth,
  req: NextRequest,
  isPublicRoute: (req: NextRequest) => boolean,
  protectedPageSegments: readonly string[],
): Promise<Response> {
  const corsResponse = handleCors(req);
  if (corsResponse) return corsResponse;

  // Redirect authenticated users from landing page to dashboard.
  // This runs in the proxy so the landing page itself can be statically cached.
  if (req.nextUrl.pathname === '/') {
    const { userId } = await auth();
    if (userId) {
      return NextResponse.redirect(new URL('/dashboard', req.url));
    }
  }

  if (requiresAuthentication(req, isPublicRoute, protectedPageSegments)) {
    const { userId, redirectToSignIn } = await auth();
    if (!userId) {
      // Browser navigations: redirect to sign-in (preserves the original URL
      // as `redirect_url` so users land back where they started after auth).
      // API requests: return 401 so client code can distinguish unauthenticated
      // from "not found". Clerk's default `auth.protect()` would rewrite browser
      // requests to /404 — bad UX (no recovery path) and breaks the prod smoke
      // test. See #8529.
      if (req.nextUrl.pathname.startsWith('/api/')) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }
      // The MCP relay token (`?mcp=`) is not carried into the sign-in flow.
      return redirectToSignIn({ returnBackUrl: stripNeverCarriedParams(req.url) });
    }
  }

  return addSecurityHeaders(startResponse(req), req);
}

/**
 * Build the proxy middleware.
 *
 * When valid Clerk keys are present, use clerkMiddleware for auth.
 * When keys are missing or invalid (CI/E2E), use passthrough.
 *
 * We use a factory function to avoid importing @clerk/nextjs/server at
 * the top level — Clerk validates keys at import time and throws a fatal
 * error if they are missing or have invalid format.
 */
function buildProxy(): (req: NextRequest) => NextResponse | Promise<NextResponse> {
  const secretKey = process.env.CLERK_SECRET_KEY;
  const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

  // Both keys must be present and have valid Clerk format prefixes
  if (!secretKey || !publishableKey || !secretKey.startsWith('sk_') || !publishableKey.startsWith('pk_')) {
    return passthroughMiddleware;
  }

  // Keys look valid — import Clerk and build the authenticated middleware.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { clerkMiddleware, createRouteMatcher } = require('@clerk/nextjs/server');

  const includeDev = process.env.NODE_ENV !== 'production';
  const isPublicRoute = createRouteMatcher(buildPublicRoutes({ includeDev }));
  const protectedPageSegments = buildProtectedPageSegments({ includeDev });

  // The production callback delegates to applyAuthDecision so the unit tests in
  // proxy.test.ts exercise the EXACT logic that runs in production — not a parallel
  // copy that can silently diverge. A single decision implementation is the whole
  // point of #8605 (route tests that never hit the real request path left CI blind).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return clerkMiddleware((auth: any, req: NextRequest) =>
    applyAuthDecision(auth, req, isPublicRoute, protectedPageSegments),
    // Enforce the token's `azp` claim (#9630). The list is exported and tested
    // as a pure function because clerkMiddleware itself is required at
    // runtime and cannot be intercepted from the unit tests.
    { authorizedParties: buildAuthorizedParties() },
  );
}

const authProxy = buildProxy();

/**
 * Preflight exact play documents after normal proxy auth/CORS/CSP handling.
 * No country check runs here: site content is open to every country, and only
 * the purchase routes refuse a sanctioned buyer (#9331).
 * Missing published metadata returns a direct404 before root Suspense can stream.
 * Lookup failures return a retryable503; other routes/methods and redirects retain their response.
 * @param req Incoming Next.js request.
 * @returns Existing proxy response, a missing-game404, or a temporary-failure503.
 */
export async function proxy(req: NextRequest): Promise<NextResponse> {
  return preflightPublishedGame(req, await authProxy(req));
}

/**
 * Apply published-game preflight to the completed authentication response.
 * @param req Incoming request whose original document is being forwarded.
 * @param response Authentication/CORS/security response from the proxy.
 * @returns Forwarding response, a missing-game404, or a temporary-failure503.
 */
export async function preflightPublishedGame(req: NextRequest, response: NextResponse): Promise<NextResponse> {
  const rewrite = response.headers.get('x-middleware-rewrite');
  // Clerk forwards auth headers by replacing next() with a same-URL rewrite.
  // A different destination is a routing/auth decision and must be preserved.
  const forwardsOriginal = rewrite !== null
    ? rewrite === req.url
    : response.headers.get('x-middleware-next') === '1';
  if (response.status !== 200 || !forwardsOriginal
      || (req.method !== 'GET' && req.method !== 'HEAD')) return response;
  const match = /^\/play\/([^/]+)\/([^/]+)\/?$/.exec(req.nextUrl.pathname);
  if (!match) return response;
  let userId: string;
  let slug: string;
  try {
    userId = decodeURIComponent(match[1]);
    slug = decodeURIComponent(match[2]);
  } catch {
    // Let Next.js reject malformed route encoding with its native400 behavior.
    return response;
  }
  try {
    const game = await loadPublishedGameMetadata(userId, slug);
    return game ? response : gameNotFoundResponse(response, req.method === 'HEAD');
  } catch {
    return gameUnavailableResponse(response, req.method === 'HEAD');
  }
}

/** Next.js static proxy matchers, including every user-controlled play slug. */
export const config = {
  matcher: [
    // Skip Next.js internals, Vercel's own `/_vercel/*` endpoints (the Web
    // Analytics and Speed Insights scripts and their beacons, which the layout
    // loads on every page and which must not meet the auth redirect), engine
    // WASM, the code editor's files (`/monaco/`), and the static files in
    // public/, which all sit at the top level.
    // The extension exclusion is anchored to a SINGLE top-level segment
    // (`[^/?]*` ... `$`): it used to be `[^?]*`, which skipped ANY path
    // containing `.html`, `.js`, ... anywhere, so a dynamic page such as
    // `/editor/abc.html` or `/blog/x.html` rendered with no proxy at all: no
    // auth redirect for the editor and no client-header stripping. That fix
    // stands on its own; the sanctions check (#9331) no longer runs here. No
    // dynamic route sits at the top level (proxyGeoBlock.test.ts fails if one
    // appears), so a top-level extension-suffixed path is only ever a public
    // file or a 404. proxyGeoBlock.test.ts evaluates this array with Next.js's
    // own matcher compiler against every dynamic route and every file in public/.
    '/((?!_next|_vercel|monitoring|engine-pkg-webgl2|engine-pkg-webgpu|monaco/|[^/?]*\\.(?:html?|css|js|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)$).*)',
    // Always run for API routes
    '/(api|trpc)/:path*',
    // Always run for /play. The first entry now matches every nested
    // extension-suffixed path too (`/play/<user>/game.html` included), so this
    // entry is belt and braces: a game slug is user-controlled and must never
    // skip the proxy, whatever the first entry becomes. Must stay in sync
    // with PLAY_ROUTE_SOURCE in lib/security/csp.ts — Next.js requires the
    // matcher to be statically analyzable, so the literal cannot be imported.
    // proxy.test.ts pins the two to the same value.
    '/play/:path*',
  ],
};
