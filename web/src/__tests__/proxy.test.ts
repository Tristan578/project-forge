// @vitest-environment node
/**
 * Behavioural tests for proxy.ts.
 *
 * Previously this suite read proxy.ts as a *string* and asserted
 * `source.toContain('/api/cron')`. That is a fake test: it passes off the
 * explanatory comment that merely mentions `/api/cron`, and it cannot tell a
 * working pattern (`/api/cron(.*)`) from a broken one (`/api/cron`, which would
 * NOT match the `/api/cron/health-monitor` subpath under Clerk's matcher). So
 * the "fix" for #8605 could regress to 401-ing the cron job and the green test
 * would never notice.
 *
 * These tests exercise real behaviour instead:
 *  - the public-route list run through the REAL Clerk `createRouteMatcher`;
 *  - the proxy's real auth decision (`applyAuthDecision`): public passes,
 *    protected API → 401, protected page → redirect, authed landing → dashboard.
 *    It is driven directly with a fake `auth()` result and the real matcher —
 *    proxy.ts pulls clerkMiddleware in via a runtime `require()` that the test
 *    runner can't intercept, so the decision logic is exported and tested as a
 *    pure function instead of through the live `proxy`;
 *  - a cross-route guard that imports every cron route and proves it 401s an
 *    unauthenticated request — making `/api/cron(.*)` safe to expose at the
 *    proxy is only valid because each cron route self-enforces CRON_SECRET.
 */
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import { createRouteMatcher } from '@clerk/nextjs/server';

import { buildPublicRoutes, buildProtectedPageSegments, requiresAuthentication, applyAuthDecision, buildAuthorizedParties, passthroughMiddleware, config } from '../proxy';
import { readFileSync } from 'node:fs';
// isPlayPath lives with the route source it is derived from; the proxy imports it
// from there so the nonce minter and the static rule cannot disagree on scope.
import { isPlayPath, PLAY_ROUTE_SOURCE } from '@/lib/security/csp';
// The declared public surface. Shared with public-social-proof.test.ts so the
// two guards cannot disagree about which routes are meant to be reachable
// without a session.
import { PUBLIC_PAGE_ROUTES } from '@/test/utils/publicSurface';
import { MCP_TOKEN_PARAM } from '@/lib/mcp/tokenParam';

vi.mock('server-only', () => ({}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function reqFor(pathname: string, init?: { method?: string; origin?: string }): any {
  const url = `https://spawnforge.ai${pathname}`;
  return {
    nextUrl: new URL(url),
    url,
    method: init?.method ?? 'GET',
    headers: new Headers(init?.origin ? { origin: init.origin } : {}),
  };
}

describe('proxy public-route matcher (real Clerk matcher)', () => {
  const isPublic = (() => {
    const matcher = createRouteMatcher(buildPublicRoutes({ includeDev: false }));
    return (pathname: string) => matcher(reqFor(pathname));
  })();

  const boundedPublicSubtrees = [
    ['/sign-in', '/sign-internal'],
    ['/sign-up', '/sign-update'],
    ['/api/auth/webhook', '/api/auth/webhooks-admin'],
    ['/api/stripe/webhook', '/api/stripe/webhooks-admin'],
    ['/play', '/playtest'],
    ['/terms', '/terms-admin'],
    ['/privacy', '/privacy-center-admin'],
    ['/community', '/community-admin'],
    ['/api/community', '/api/community-admin'],
    ['/api/waitlist', '/api/waitlist-admin'],
    ['/api/docs', '/api/docs-admin'],
    ['/api-docs', '/api-docs-admin'],
    ['/api/openapi', '/api/openapi-admin'],
    ['/api/health', '/api/health-admin'],
    ['/api/status', '/api/status-admin'],
    ['/api/cron', '/api/cron-admin'],
    ['/api/sentry', '/api/sentry-admin'],
    ['/monitoring', '/monitoring-admin'],
    ['/faq', '/faq-admin'],
    ['/about', '/about-admin'],
    ['/compare', '/compare-admin'],
    ['/use-cases', '/use-cases-admin'],
    ['/changelog', '/changelog-admin'],
    ['/blog', '/blogadmin'],
  ] as const;

  it.each(boundedPublicSubtrees)(
    'bounds public subtree %s at a path-segment boundary',
    (route, nearMiss) => {
      expect(isPublic(route)).toBe(true);
      expect(isPublic(`${route}/__matcher_probe__`)).toBe(true);
      expect(isPublic(nearMiss), `${nearMiss} must remain protected`).toBe(false);
    },
  );

  it('contains no bare suffix-wildcard patterns', () => {
    for (const includeDev of [false, true]) {
      const unsafe = buildPublicRoutes({ includeDev }).filter(
        pattern => pattern.endsWith('(.*)') && !pattern.endsWith('/(.*)'),
      );
      expect(unsafe).toEqual([]);
    }
  });

  it('treats Vercel cron subpaths as public so CRON_SECRET auth can run (#8605)', () => {
    // The whole point of #8605: the *subpath* the scheduler actually calls must
    // match. A bare `/api/cron` pattern (no `(.*)`) fails this assertion even
    // though the old substring check passed — which is the bug class we are
    // closing.
    expect(isPublic('/api/cron/health-monitor')).toBe(true);
    expect(isPublic('/api/cron')).toBe(true);
  });

  it('keeps authenticated endpoints protected (not public)', () => {
    expect(isPublic('/api/generate/gdd')).toBe(false);
    expect(isPublic('/api/generate')).toBe(false);
    expect(isPublic('/api/projects')).toBe(false);
    expect(isPublic('/dashboard')).toBe(false);
  });

  it('keeps the other unauthenticated routes public', () => {
    expect(isPublic('/api/health')).toBe(true);
    expect(isPublic('/api/status/live')).toBe(true);
    expect(isPublic('/api/auth/webhook')).toBe(true);
    expect(isPublic('/api/stripe/webhook')).toBe(true);
    expect(isPublic('/api/community/feed')).toBe(true);
    expect(isPublic('/sign-in')).toBe(true);
    expect(isPublic('/sign-up/sso-callback')).toBe(true);
  });

  it('treats the waitlist endpoint as public so unauthenticated visitors can sign up (#8730)', () => {
    // The /sign-up waitlist form posts here from visitors who BY DEFINITION
    // have no Clerk session. If this pattern disappears, production 401s every
    // real submission before the route's own rate limit/honeypot/validation
    // ever run — the exact omission class this matcher suite exists to catch.
    expect(isPublic('/api/waitlist')).toBe(true);
    // Pin the trailing (.*) — any future sub-path (e.g. /api/waitlist/confirm)
    // must stay public too; an exact-match tightening would silently 401 it.
    expect(isPublic('/api/waitlist/confirm')).toBe(true);
  });

  /**
   * The gap #9060 was filed for: five page routes rendered for anonymous
   * visitors by design — `/docs`, `/health`, `/robots.txt`, `/sitemap.xml`,
   * `/opengraph-image` — and every one of them was redirected to sign-in
   * because nothing listed them here. Pages are now protected by an explicit
   * list (buildProtectedPageSegments), but a public route still has to be
   * listed here: the API default-deny and the route classification below both
   * read this list.
   */
  it.each(PUBLIC_PAGE_ROUTES)('treats the declared public page route %s as public (#9060)', (route) => {
    expect(
      isPublic(route),
      `${route} is declared public in publicSurface.ts but buildPublicRoutes() does not match it — anonymous visitors get redirected to sign-in. Add it to buildPublicRoutes(), do not delete the declaration.`,
    ).toBe(true);
  });

  it('exposes the crawler and unfurler surfaces (#9060)', () => {
    // `.txt`/`.xml` are NOT in the matcher's static-extension exclusion list,
    // so these genuinely reach Clerk — which is why /llms.txt already had to be
    // listed, and why these three did too.
    expect(isPublic('/robots.txt')).toBe(true);
    expect(isPublic('/sitemap.xml')).toBe(true);
    expect(isPublic('/opengraph-image')).toBe(true);
    // The pricing segment owns its own OG image; a bare '/pricing' pattern
    // matched the page but not the image.
    expect(isPublic('/pricing/opengraph-image')).toBe(true);
  });

  it('does not widen the public surface past the declared routes (#9060)', () => {
    // Regression guard on the fix itself: `(.*)` suffixes are easy to over-apply.
    // These four are authenticated surfaces and must stay protected.
    for (const route of ['/dashboard', '/settings', '/editor', '/admin']) {
      expect(isPublic(route), `${route} must not be public`).toBe(false);
    }
    // The subtree patterns are meant to cover sub-paths of the segment.
    expect(isPublic('/health/detail')).toBe(true);
    expect(isPublic('/docs/getting-started')).toBe(true);
  });

  /**
   * Clerk's `createRouteMatcher` goes through `@clerk/shared`'s vendored
   * pathToRegexp, NOT the tree's path-to-regexp 8.x (which rejects `(.*)`
   * outright). In that vendored version `(.*)` is a bare SUFFIX wildcard with
   * no path-segment boundary, so `'/health(.*)'` also matches `/healthz` and
   * `/health-internal`.
   *
   * That is an auth hole opened by a spelling rather than by a decision: any
   * future route that merely shares a prefix with a public one becomes public
   * too, silently. These assertions pin the two-pattern form
   * (`'/x' + '/x/(.*)'`) that closes it — measured against the real matcher,
   * which is what this file imports.
   *
   * Scope note: the pre-existing bare `X(.*)` entries in buildPublicRoutes()
   * have the same shape and are tracked separately in #9109 — converting them
   * is a distinct change with its own blast radius, not a drive-by here. (An
   * earlier revision of this comment guessed "~18"; the measured count is
   * higher, which is exactly why the audit is its own ticket rather than a
   * number maintained by hand in a comment.)
   */
  it.each([
    '/healthz',
    '/health-internal',
    '/healthcheck-admin',
    '/docsecret',
    '/pricingadmin',
    '/opengraph-image-admin',
  ])('does not leak the sibling-prefix route %s through a suffix wildcard', (route) => {
    expect(
      isPublic(route),
      `${route} shares a prefix with a public route but is NOT that route. If this fails, a bare 'X(.*)' pattern has been reintroduced — use 'X' plus 'X/(.*)' instead.`,
    ).toBe(false);
  });

  it('only exposes the /dev auth-bypass route when includeDev (non-production) (#7915)', () => {
    const prod = createRouteMatcher(buildPublicRoutes({ includeDev: false }));
    const dev = createRouteMatcher(buildPublicRoutes({ includeDev: true }));
    expect(prod(reqFor('/dev'))).toBe(false);
    expect(dev(reqFor('/dev'))).toBe(true);
    expect(dev(reqFor('/dev/example'))).toBe(true);
    expect(dev(reqFor('/developer'))).toBe(false);
  });
});

describe('proxy auth decision (applyAuthDecision, real matcher)', () => {
  // The real matcher the production proxy uses (production gating: /dev protected).
  const isPublicRoute = createRouteMatcher(buildPublicRoutes({ includeDev: false }));
  const protectedPageSegments = buildProtectedPageSegments({ includeDev: false });

  const redirectToSignIn = vi.fn(
    (opts: { returnBackUrl: string }) =>
      new Response(null, { status: 307, headers: { 'x-return-url': opts.returnBackUrl } }),
  );
  // Unauthenticated session — the path #8605/#8529 care about.
  const unauthed = async () => ({ userId: null, redirectToSignIn });
  // Authenticated session — exercises the landing-page redirect branch.
  const authed = async () => ({ userId: 'user_123', redirectToSignIn });

  it('lets an unauthenticated request through to a public cron route (#8605)', async () => {
    const res = await applyAuthDecision(unauthed, reqFor('/api/cron/health-monitor'), isPublicRoute, protectedPageSegments);
    expect(res.status).toBe(200);
    // Never asked Clerk to redirect — the route was treated as public.
    expect(redirectToSignIn).not.toHaveBeenCalled();
  });

  it('lets an unauthenticated POST through to the public waitlist endpoint (#8730)', async () => {
    const res = await applyAuthDecision(
      unauthed,
      reqFor('/api/waitlist', { method: 'POST' }),
      isPublicRoute,
      protectedPageSegments,
    );
    expect(res.status).toBe(200);
    expect(redirectToSignIn).not.toHaveBeenCalled();
  });

  // A published game's page is public, and this is the request that loads the
  // game into it (#10560).
  it('lets an unauthenticated visitor load a published game (#10560)', async () => {
    redirectToSignIn.mockClear();
    const res = await applyAuthDecision(unauthed, reqFor('/api/play/user_1/my-game'), isPublicRoute, protectedPageSegments);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-middleware-next')).toBe('1');
  });

  it.each([
    ['POST', '/api/play/user_1/my-game/remix'],
    ['GET', '/api/play/user_1/my-game/leaderboard'],
    ['POST', '/api/play/user_1/my-game/leaderboard'],
    ['GET', '/api/play/user_1/my-game/anything/deeper'],
    ['GET', '/api/play/user_1'],
    ['GET', '/api/play'],
    ['GET', '/api/playtest/user_1/my-game'],
  ])('still answers 401 to an unauthenticated %s %s (#10560)', async (method, pathname) => {
    const res = await applyAuthDecision(unauthed, reqFor(pathname, { method }), isPublicRoute, protectedPageSegments);
    expect(res.status).toBe(401);
  });

  it('returns 401 (not a redirect) for an unauthenticated protected API request (#8529)', async () => {
    const res = await applyAuthDecision(unauthed, reqFor('/api/generate/gdd'), isPublicRoute, protectedPageSegments);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe('Unauthorized');
  });

  it('redirects an unauthenticated protected page nav to sign-in, never /404 (#8529)', async () => {
    redirectToSignIn.mockClear();
    const res = await applyAuthDecision(unauthed, reqFor('/dashboard'), isPublicRoute, protectedPageSegments);
    expect(res.status).toBe(307);
    // Must preserve the original URL so the user lands back where they started.
    expect(redirectToSignIn).toHaveBeenCalledWith({ returnBackUrl: 'https://spawnforge.ai/dashboard' });
  });

  // `?mcp=` is the MCP relay token (MCP_TOKEN_PARAM, lib/mcp/tokenParam.ts). Handing it to Clerk
  // as returnBackUrl would copy a credential into the sign-in redirect URL.
  it.each([
    [`/editor/p1?${MCP_TOKEN_PARAM}=secret-token&tab=scene`, 'https://spawnforge.ai/editor/p1?tab=scene'],
    [`/editor/p1?tab=scene&${MCP_TOKEN_PARAM}=secret-token`, 'https://spawnforge.ai/editor/p1?tab=scene'],
    [`/editor/p1?${MCP_TOKEN_PARAM}=secret-token`, 'https://spawnforge.ai/editor/p1'],
    [`/editor/p1?${MCP_TOKEN_PARAM}=secret-token&${MCP_TOKEN_PARAM}=secret-token-2`, 'https://spawnforge.ai/editor/p1'],
  ])('drops the mcp relay token from the sign-in return URL (%s)', async (path, expected) => {
    redirectToSignIn.mockClear();
    const res = await applyAuthDecision(unauthed, reqFor(path), isPublicRoute, protectedPageSegments);
    expect(res.status).toBe(307);
    expect(redirectToSignIn).toHaveBeenCalledTimes(1);
    const { returnBackUrl } = redirectToSignIn.mock.calls[0][0];
    expect(returnBackUrl).toBe(expected);
    expect(returnBackUrl).not.toContain('secret-token');
  });

  it('hands Clerk a return URL with no mcp token byte for byte, without re-serialising its query', async () => {
    redirectToSignIn.mockClear();
    // URLSearchParams would rewrite this query to `q=a+b&flag=`: proof the
    // common case is passed through as-is rather than parsed and rebuilt.
    await applyAuthDecision(unauthed, reqFor('/editor/p1?q=a%20b&flag'), isPublicRoute, protectedPageSegments);
    expect(redirectToSignIn).toHaveBeenCalledWith({
      returnBackUrl: 'https://spawnforge.ai/editor/p1?q=a%20b&flag',
    });
  });

  it('redirects an authenticated user away from the landing page to the dashboard', async () => {
    const res = await applyAuthDecision(authed, reqFor('/'), isPublicRoute, protectedPageSegments);
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('https://spawnforge.ai/dashboard');
  });

  // Before this fix every non-public path redirected to sign-in, including paths
  // no route serves: `/refunds` and `/contact` answered 307 instead of the 404 page.
  it.each(['/refunds', '/contact', '/does-not-exist', '/does-not-exist/deeper/still', '/trpc/x'])(
    'lets an unknown page path %s fall through to Next.js (which renders the 404 page)',
    async (pathname) => {
      redirectToSignIn.mockClear();
      const res = await applyAuthDecision(unauthed, reqFor(pathname), isPublicRoute, protectedPageSegments);
      expect(res.status).toBe(200);
      expect(res.headers.get('x-middleware-next')).toBe('1');
      expect(redirectToSignIn).not.toHaveBeenCalled();
    },
  );

  it.each([
    '/dashboard',
    '/dashboard/analytics',
    '/editor/p1',
    '/settings',
    '/admin/economics',
    '/dev', // production gating: includeDev is false in this suite
    // Spellings Next.js may route to the same page must not read as "unknown".
    '/%65ditor/p1',
    '/Editor/p1',
    '//editor/p1',
    '/dashboard/',
  ])('still redirects an unauthenticated request for the protected page %s', async (pathname) => {
    redirectToSignIn.mockClear();
    const res = await applyAuthDecision(unauthed, reqFor(pathname), isPublicRoute, protectedPageSegments);
    expect(res.status).toBe(307);
    expect(redirectToSignIn).toHaveBeenCalledTimes(1);
  });

  it.each(['/api/does-not-exist', '/api/projects', '/api', '/%61pi/projects'])(
    'keeps the API default-deny: %s still needs a session',
    (pathname) => {
      expect(requiresAuthentication(reqFor(pathname), isPublicRoute, protectedPageSegments)).toBe(true);
    },
  );

  it('answers 401, not a 404 or a redirect, for an unknown API path', async () => {
    const res = await applyAuthDecision(unauthed, reqFor('/api/does-not-exist'), isPublicRoute, protectedPageSegments);
    expect(res.status).toBe(401);
  });

  it('leaves malformed percent-encoding to Clerk, which answers 400 for MalformedURLError', () => {
    // Unchanged behaviour: the real matcher throws, and clerkMiddleware's
    // handleControlFlowErrors turns that into a 400.
    expect(() => requiresAuthentication(reqFor('/%E0%A4%A'), isPublicRoute, protectedPageSegments))
      .toThrow(expect.objectContaining({ name: 'MalformedURLError' }));
    // With a matcher that does not throw, the proxy's own decode fails closed.
    expect(requiresAuthentication(reqFor('/%E0%A4%A'), () => false, protectedPageSegments)).toBe(true);
  });

  it('lets the public routes through untouched', () => {
    for (const pathname of ['/', '/pricing', '/play/u/slug', '/community', '/terms', '/privacy', '/docs', '/sitemap.xml', '/robots.txt']) {
      expect(requiresAuthentication(reqFor(pathname), isPublicRoute, protectedPageSegments), pathname).toBe(false);
    }
  });

  it('protects /dev only in production (#7915)', () => {
    expect(buildProtectedPageSegments({ includeDev: false })).toContain('dev');
    expect(buildProtectedPageSegments({ includeDev: true })).not.toContain('dev');
  });
});

/**
 * `/api/play/:userId/:slug` matches by shape, so a new route file of the same
 * shape (`api/play/featured/list`) would become public without anyone deciding
 * it. This walks the real tree and pins the public set to one route.
 */
describe('exposes exactly one route under /api/play (#10560)', () => {
  const playDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../app/api/play');
  const isPublic = createRouteMatcher(buildPublicRoutes({ includeDev: false }));

  // As Next.js reads them: any script extension, and route groups `(x)` are not in the address.
  const routesOf = (files: string[]) => files
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => /(^|\/)route\.[jt]sx?$/.test(file))
    .map((file) => file.split('/').slice(0, -1).filter((part) => !/^\(.*\)$/.test(part)).join('/'));
  const routes = routesOf(readdirSync(playDir, { recursive: true, encoding: 'utf8' }));

  it('finds the routes it is meant to check (vacuity guard)', () => {
    expect(routes).toEqual(expect.arrayContaining(['[userId]/[slug]', '[userId]/[slug]/remix']));
  });

  it('is only the published game itself', () => {
    const open = routes.filter((route) => isPublic(reqFor(`/api/play/${route.replace(/\[(\w+)\]/g, '$1')}`)));
    expect(open).toEqual(['[userId]/[slug]']);
  });

  it('would see one in a route group or in a JavaScript file (#10567)', () => {
    expect(routesOf(['(open)/[userId]/[slug]/route.js', '[userId]\\(a)\\[slug]\\route.tsx', '[userId]/[slug]/route.test.ts']))
      .toEqual(['[userId]/[slug]', '[userId]/[slug]']);
  });

  // The proxy goes by the address alone, so another method would be open to everyone too.
  it('answers GET only (#10567)', async () => {
    const route = await import('../app/api/play/[userId]/[slug]/route');
    expect(Object.keys(route).filter((name) => /^[A-Z]+$/.test(name))).toEqual(['GET']);
  });
});

/**
 * Pages are protected by an explicit list now, so a NEW authenticated page that
 * nobody adds to buildProtectedPageSegments() would be served to anonymous
 * visitors. This walks `src/app` (the subject, read at run time) and fails on any
 * top-level route segment that is neither public nor protected.
 */
describe('classifies every top-level app route as public or protected', () => {
  const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../app');
  const isPublic = createRouteMatcher(buildPublicRoutes({ includeDev: false }));
  const protectedSegments = buildProtectedPageSegments({ includeDev: false });

  /** Top-level URL segments, with route groups `(x)` flattened and private `_x` folders skipped. */
  function topLevelSegments(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const name = entry.name;
      if (name === '__tests__' || name.startsWith('_') || name.startsWith('@')) continue;
      if (name.startsWith('(') && name.endsWith(')')) {
        out.push(...topLevelSegments(path.join(dir, name)));
        continue;
      }
      out.push(name);
    }
    return out;
  }

  const segments = topLevelSegments(appDir).filter((s) => s !== 'api');

  it('finds the app routes it is meant to classify (vacuity guard)', () => {
    expect(segments.length).toBeGreaterThan(15);
    for (const known of ['dashboard', 'editor', 'play', 'pricing', 'terms']) {
      expect(segments).toContain(known);
    }
  });

  it.each(segments)('/%s is public or listed as protected', (segment) => {
    expect(
      segment.startsWith('['),
      `A dynamic top-level segment (${segment}) would capture every unknown path. Decide its auth rule in proxy.ts first.`,
    ).toBe(false);
    const pub = isPublic(reqFor(`/${segment}`));
    const prot = protectedSegments.includes(segment);
    expect(
      pub || prot,
      `src/app/${segment} is neither matched by buildPublicRoutes() nor listed in buildProtectedPageSegments(). An unlisted page is served without a session check at the proxy.`,
    ).toBe(true);
    expect(pub && prot, `/${segment} is listed as both public and protected`).toBe(false);
  });

  it('lists no protected segment that has no route behind it', () => {
    for (const segment of protectedSegments) {
      expect(segments, `buildProtectedPageSegments() names "${segment}" but src/app has no such route`).toContain(segment);
    }
  });
});

describe('per-request CSP nonce on /play (PF-1018, #9038)', () => {
  const isPublicRoute = createRouteMatcher(buildPublicRoutes({ includeDev: false }));
  const protectedPageSegments = buildProtectedPageSegments({ includeDev: false });
  const unauthed = async () => ({
    userId: null,
    redirectToSignIn: () => new Response(null, { status: 307 }),
  });

  /**
   * Read the headers the proxy FORWARDS to the app.
   * `NextResponse.next({ request: { headers } })` encodes the rewritten request
   * as `x-middleware-override-headers` (the complete replacement set) plus one
   * `x-middleware-request-<name>` per value. Asserting on that encoding is what
   * makes "the page can read this nonce" and "a client cannot supply one"
   * testable at all — there is no other observable seam for a request rewrite.
   */
  function forwardedHeaders(res: Response): Headers {
    const names = res.headers.get('x-middleware-override-headers');
    const out = new Headers();
    if (!names) return out;
    for (const name of names.split(',').filter(Boolean)) {
      out.set(name, res.headers.get(`x-middleware-request-${name}`) ?? '');
    }
    return out;
  }

  /**
   * Report whether a client-supplied header was STRIPPED, not merely unobservable.
   *
   * Checking `!forwardedHeaders(res).has(name)` alone is vacuous: if the proxy
   * skips the rewrite entirely, there is no override encoding to read, the
   * helper returns an empty set, and the assertion passes — while the original
   * attacker-supplied header flows through to the app untouched. That is the
   * vulnerable case, so the rewrite must be proven to have HAPPENED first.
   * (Verified by mutation: narrowing CLIENT_SPOOFABLE_HEADERS to `['x-nonce']`
   * passes the naive form of this check and fails this one.)
   *
   * Both facts are returned as one object and asserted at the call site with a
   * single `toEqual`, so neither half can be dropped and neither the "rewrite
   * happened" precondition nor the strip itself can go unchecked.
   */
  const STRIPPED = { requestWasRewritten: true, headerForwardedToApp: false };
  function strippedState(res: Response, name: string) {
    return {
      requestWasRewritten: res.headers.get('x-middleware-override-headers') !== null,
      headerForwardedToApp: forwardedHeaders(res).has(name),
    };
  }

  const play = (init?: { headers?: Record<string, string> }) => {
    const req = reqFor('/play/user_abc/my-game');
    for (const [k, v] of Object.entries(init?.headers ?? {})) req.headers.set(k, v);
    return applyAuthDecision(unauthed, req, isPublicRoute, protectedPageSegments);
  };

  it('identifies the play routes without matching a sibling prefix', () => {
    expect(isPlayPath('/play')).toBe(true);
    expect(isPlayPath('/play/user_abc/my-game')).toBe(true);
    expect(isPlayPath('/playground')).toBe(false);
    expect(isPlayPath('/community/play')).toBe(false);
  });

  it('runs the proxy on EVERY /play URL, including extension-suffixed slugs', () => {
    // The first matcher entry excludes any path ending in an allowlisted
    // extension (.html/.js/.css/...). A game slug is user-controlled, so
    // `/play/<user>/game.html` is a legal [slug] match that renders a real HTML
    // document — without an explicit /play entry it would skip the proxy
    // entirely: no header stripping, no nonce. Next.js requires the matcher to
    // be statically analyzable, so the literal cannot be imported; this pins the
    // duplicate to PLAY_ROUTE_SOURCE so the two cannot drift.
    expect(config.matcher).toContain(PLAY_ROUTE_SOURCE);
  });

  it('emits a response CSP that authorizes inline scripts by nonce', async () => {
    // The defect: /play shipped a policy with neither a nonce nor
    // 'unsafe-inline', so Next.js's inline hydration bootstrap was blocked and
    // every published game rendered blank.
    const csp = (await play()).headers.get('Content-Security-Policy') ?? '';
    const script = csp.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src '));
    expect(script).toMatch(/'nonce-[A-Za-z0-9+/=]+'/);
    // Scoped to script-src: style-src legitimately keeps 'unsafe-inline'.
    expect(script).not.toContain("'unsafe-inline'");
    expect(script).toContain("'wasm-unsafe-eval'");
    expect(script).not.toContain(" 'unsafe-eval'");
  });

  it('hands the SAME nonce to the app as it advertises in the header', async () => {
    // A mismatch here is the silent failure mode: the header looks correct and
    // the page still renders blank because its own <script nonce> disagrees.
    const res = await play();
    const nonce = forwardedHeaders(res).get('x-nonce');
    expect(nonce).toBeTruthy();
    expect(res.headers.get('Content-Security-Policy')).toContain(`'nonce-${nonce}'`);
    // Next.js reads the nonce off the request CSP to stamp its OWN scripts.
    expect(forwardedHeaders(res).get('content-security-policy')).toBe(
      res.headers.get('Content-Security-Policy'),
    );
  });

  it('mints a fresh nonce per request', async () => {
    const [a, b] = await Promise.all([play(), play()]);
    expect(a.headers.get('Content-Security-Policy')).not.toBe(
      b.headers.get('Content-Security-Policy'),
    );
  });

  it('ignores a client-supplied nonce and CSP rather than trusting them', async () => {
    const res = await play({
      headers: { 'x-nonce': 'attacker-chosen', 'content-security-policy': 'script-src *' },
    });
    const fwd = forwardedHeaders(res);
    expect(fwd.get('x-nonce')).not.toBe('attacker-chosen');
    expect(res.headers.get('Content-Security-Policy')).not.toContain('attacker-chosen');
    expect(fwd.get('content-security-policy')).not.toBe('script-src *');
  });

  it('strips client-supplied nonce headers on non-play routes too', async () => {
    // Otherwise any page reading `x-nonce` would trust caller-controlled input.
    const req = reqFor('/community/games/1');
    req.headers.set('x-nonce', 'attacker-chosen');
    expect(
      strippedState(await applyAuthDecision(unauthed, req, isPublicRoute, protectedPageSegments), 'x-nonce'),
    ).toEqual(STRIPPED);
  });

  it('strips a client-supplied CSP on non-play routes even with no x-nonce', async () => {
    // `CLIENT_SPOOFABLE_HEADERS` treats both names identically, but the sibling
    // test above only supplies `x-nonce`. Without this case, a regression that
    // narrowed the strip to `x-nonce` alone would stay green while letting a
    // caller hand the app a `content-security-policy` request header of their
    // choosing — the exact input Next.js reads to nonce its bootstrap scripts.
    const req = reqFor('/community/games/1');
    req.headers.set('content-security-policy', 'script-src *');
    expect(
      strippedState(await applyAuthDecision(unauthed, req, isPublicRoute, protectedPageSegments), 'content-security-policy'),
    ).toEqual(STRIPPED);
  });

  it('strips a client-supplied report-only CSP, which Next also reads a nonce from', async () => {
    // `app-render.js` resolves the nonce as
    //   headers['content-security-policy'] || headers['content-security-policy-report-only']
    // so stripping only the enforcing header still lets a caller smuggle a nonce
    // of their choosing through the report-only name and have Next stamp it onto
    // every framework script. Both names must be stripped.
    const req = reqFor('/community/games/1');
    req.headers.set('content-security-policy-report-only', "script-src 'nonce-attacker'");
    expect(
      strippedState(
        await applyAuthDecision(unauthed, req, isPublicRoute, protectedPageSegments),
        'content-security-policy-report-only',
      ),
    ).toEqual(STRIPPED);
  });

  it('strips a report-only CSP on /play so it cannot shadow the minted nonce', async () => {
    const res = await play({
      headers: { 'content-security-policy-report-only': "script-src 'nonce-attacker'" },
    });
    const fwd = forwardedHeaders(res);
    expect(fwd.has('content-security-policy-report-only')).toBe(false);
    // The forwarded enforcing header is the one the proxy minted, not the attacker's.
    expect(fwd.get('content-security-policy')).toContain(`'nonce-${fwd.get('x-nonce')}'`);
  });

  it('applies the same nonce policy on the Clerk-less passthrough path', async () => {
    // `buildProxy()` falls back to passthroughMiddleware whenever Clerk keys are
    // absent or malformed — which is precisely how the DB-less E2E gate and any
    // mis-provisioned deployment run. Proving the nonce only on the Clerk path
    // would leave the branch CI actually exercises unverified.
    const res = passthroughMiddleware(reqFor('/play/user_abc/my-game'));
    const nonce = forwardedHeaders(res).get('x-nonce');
    expect(nonce).toBeTruthy();
    expect(res.headers.get('Content-Security-Policy')).toContain(`'nonce-${nonce}'`);
  });

  it('strips client-supplied nonce headers on the passthrough path too', async () => {
    const req = reqFor('/play/user_abc/my-game');
    req.headers.set('x-nonce', 'attacker-chosen');
    req.headers.set('content-security-policy', 'script-src *');
    const res = passthroughMiddleware(req);
    expect(forwardedHeaders(res).get('x-nonce')).not.toBe('attacker-chosen');
    expect(res.headers.get('Content-Security-Policy')).not.toContain('attacker-chosen');
  });

  it('leaves ordinary non-play requests untouched (no nonce, no CSP header)', async () => {
    // The static next.config.ts rules own CSP everywhere else; the proxy must
    // not start overriding them as a side effect of this fix.
    const res = await applyAuthDecision(unauthed, reqFor('/community/games/1'), isPublicRoute, protectedPageSegments);
    expect(res.headers.get('Content-Security-Policy')).toBeNull();
    expect(res.headers.get('x-middleware-override-headers')).toBeNull();
  });
});

describe('cron routes self-enforce auth (guard for the public-at-proxy decision)', () => {
  // Exposing `/api/cron(.*)` at the proxy (#8605) is only safe because every
  // cron route rejects an unauthenticated request itself. This guard imports
  // EVERY cron route and proves it 401s without a CRON_SECRET — so a future
  // cron route added without auth fails CI rather than silently shipping an
  // open, Clerk-bypassed endpoint.
  const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
  const cronDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../app/api/cron');

  // Recursively collect every `route.ts` under app/api/cron, skipping test dirs.
  function findCronRoutes(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name === '__tests__') continue;
        out.push(...findCronRoutes(path.join(dir, entry.name)));
      } else if (entry.name === 'route.ts' || entry.name === 'route.tsx') {
        out.push(path.join(dir, entry.name));
      }
    }
    return out;
  }
  const cronRoutes = findCronRoutes(cronDir);

  beforeAll(() => {
    vi.stubEnv('CRON_SECRET', ''); // unconfigured → every cron route must reject
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it('discovers at least one cron route to guard', () => {
    expect(cronRoutes.length).toBeGreaterThan(0);
  });

  for (const routePath of cronRoutes) {
    const rel = path.relative(cronDir, routePath);
    it(`${rel} returns 401 for an unauthenticated request`, async () => {
      const mod = (await import(routePath)) as Record<string, unknown>;
      const handlers = HTTP_METHODS.filter((m) => typeof mod[m] === 'function');
      expect(handlers.length).toBeGreaterThan(0);
      for (const method of handlers) {
        const handler = mod[method] as (req: NextRequest) => Promise<Response>;
        const res = await handler(
          new NextRequest('https://spawnforge.ai/api/cron/x', { method }),
        );
        expect(res.status).toBe(401);
      }
    });
  }
});

describe('authorizedParties — the azp claim is enforced (#9630)', () => {
  const env = (extra: Record<string, string | undefined>) =>
    ({ NODE_ENV: 'production', ...extra }) as NodeJS.ProcessEnv;

  it('names the production origins, so a token minted for another Clerk origin is rejected', () => {
    expect(buildAuthorizedParties(env({ STAGING_URL: 'https://staging.spawnforge.ai' }))).toEqual([
      'https://spawnforge.ai',
      'https://www.spawnforge.ai',
      'https://staging.spawnforge.ai',
    ]);
  });

  it('is never empty in production, even with no optional env at all', () => {
    const parties = buildAuthorizedParties(env({}));
    expect(parties.length).toBeGreaterThan(0);
    expect(parties).toContain('https://spawnforge.ai');
  });

  it('adds the Vercel deployment and branch origins so preview deployments can sign in', () => {
    const parties = buildAuthorizedParties(
      env({ VERCEL_URL: 'spawnforge-abc123-tnolan.vercel.app', VERCEL_BRANCH_URL: 'https://spawnforge-git-feat-tnolan.vercel.app' }),
    );
    expect(parties).toContain('https://spawnforge-abc123-tnolan.vercel.app');
    expect(parties).toContain('https://spawnforge-git-feat-tnolan.vercel.app');
    expect(new Set(parties).size).toBe(parties.length);
  });

  it('uses the localhost origins outside production', () => {
    expect(buildAuthorizedParties({ NODE_ENV: 'development' } as NodeJS.ProcessEnv)).toEqual([
      'http://localhost:3000',
      'http://127.0.0.1:3000',
      'http://localhost:3001',
    ]);
  });

  it('is wired into clerkMiddleware (source pin — the middleware is required at runtime and cannot be intercepted here)', () => {
    const source = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../proxy.ts'), 'utf8');
    const call = source.slice(source.indexOf('return clerkMiddleware('));
    expect(call).toContain('{ authorizedParties: buildAuthorizedParties() }');
  });
});
