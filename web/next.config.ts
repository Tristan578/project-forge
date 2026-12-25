import path from "node:path";
import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD } from "next/constants";
import { withSentryConfig } from "@sentry/nextjs/config";
import withBundleAnalyzer from "@next/bundle-analyzer";
import createNextIntlPlugin from "next-intl/plugin";
import { withBotId } from "botid/next/config";
import { buildCspRouteRules, playCspOptionsFromEnv } from "./src/lib/security/csp";
import { assertClerkPublishableKeyShape } from "./src/lib/auth/clerkKey";
import { CODE_EDITOR_ROOT } from "./src/lib/scripting/codeEditorFiles";
import { copyCodeEditor } from "./scripts/copy-code-editor";

// Fail the build on a configured-but-unusable Clerk publishable key (#9044).
// A MISSING key is fine and stays fine — local checkouts and CI E2E builds have
// none. A key that is PRESENT but cannot work is always a paste error, and the
// old inline prefix check treated it as "Clerk is not set up here". That is how
// docs.spawnforge.ai shipped with every sign-in dead and no signal anywhere;
// the same paste into this project's env var would take the paid funnel with
// it. Checked here rather than at runtime so the deploy goes red instead of the
// live site.
assertClerkPublishableKeyShape();

// The sandboxed script transport's build-time loader (#8700) and the one file it
// rewrites — see the `turbopack` / `webpack` entries below.
const SANDBOX_WORKER_LOADER = path.join(process.cwd(), "scripts", "sandbox-worker-loader.cjs");
const SANDBOX_WORKER_PLACEHOLDER = "scriptWorkerSource.bundle.ts";
const SANDBOX_WORKER_PLACEHOLDER_RE = /[\\/]src[\\/]lib[\\/]scripting[\\/]scriptWorkerSource\.bundle\.ts$/;

// The player inside exported games, as text (#10756).
const EXPORTED_PLAYER_LOADER = path.join(process.cwd(), "scripts", "exported-player-loader.cjs");
const EXPORTED_PLAYER_PLACEHOLDER = "exportedPlayer.bundle.ts";
const EXPORTED_PLAYER_PLACEHOLDER_RE = /[\\/]src[\\/]lib[\\/]export[\\/]exportedPlayer\.bundle\.ts$/;

const analyzer = withBundleAnalyzer({
  enabled: process.env.ANALYZE === "true",
});
const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

// Per-route Content-Security-Policy rules. ORDER IS LOAD-BEARING: Next.js applies
// every matching headers() rule and the LAST writer of a duplicate key wins (it
// is NOT a browser-style intersection). buildCspRouteRules() therefore emits the
// permissive global /:path* rule FIRST and the tightened /play + content-route
// overrides AFTER it, so each override is the last writer for its paths and
// 'unsafe-eval' is actually dropped there (#8612, #8634). Single source of truth
// + ordering contract live in src/lib/security/csp.ts and are unit-tested.
// Options come from playCspOptionsFromEnv() — the SAME call the proxy makes when
// it mints the nonce — so the two writers of the /play header differ only in the
// nonce, and a field added there reaches both writers automatically.
const cspRouteRules = buildCspRouteRules(playCspOptionsFromEnv());

// Non-CSP security headers applied to every route. CSP is intentionally NOT here
// — it comes from cspRouteRules so the last-writer-wins ordering is explicit and
// testable. These keys never collide with the CSP rules, so their order is moot.
const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-XSS-Protection", value: "1; mode=block" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
  // Enables the JS Self-Profiling API that Sentry's browserProfilingIntegration
  // (instrumentation-client.ts) samples. WITHOUT this header the API is simply
  // absent from the page and the integration no-ops — no console error, no
  // Sentry warning, just an empty profile stream. Chromium-only by design;
  // other engines ignore the header. Pinned by sentry-regressions.test.ts.
  { key: "Document-Policy", value: "js-profiling" },
];

const nextConfig: NextConfig = {
  transpilePackages: ["@spawnforge/ui"],
  // Development only. The player's local setup opens the site on this address, because
  // games run on names under `localhost` (docs/operations/player-host.md), and Next
  // refuses its own development requests from an address that is not listed.
  allowedDevOrigins: ["127.0.0.1"],
  // @sentry/profiling-node ships a native V8 CpuProfiler .node addon, which
  // Turbopack cannot bundle. Next 16.2.12 ALREADY externalizes it by default —
  // it is listed under "Native Node.js addons" in
  // node_modules/next/dist/lib/server-external-packages.jsonc — so this entry is
  // redundant TODAY and is kept deliberately, not because the build needs it:
  // Next's built-in list is an implementation detail that has churned before,
  // and the failure mode when an entry silently leaves it is an opaque native-
  // binary bundling error at build time. Declaring it here makes the requirement
  // survive a Next upgrade. Pinned by sentry-regressions.test.ts.
  serverExternalPackages: ["@sentry/profiling-node"],
  compress: true,
  // This is a top-level config option that gates the experimental caching
  // a build error: "Error: Caching is not enabled in the current environment."
  // Forward browser console logs to the terminal during `next dev` (16.2+).
  // Enables real-time visibility into client-side errors without opening DevTools.
  logging: {
    browserToTerminal: true,
  },
  experimental: {
    // SRI removed (2026-03-29): Vercel's CDN post-processes JS chunks after
    // build (edge compression, immutable cache rewriting), invalidating the
    // build-time sha256 hashes. Every script fails browser integrity checks,
    // producing a blank page on routes requiring client JS (e.g. /sign-in).
    // Compensating control: strict CSP script-src 'self' + named allowlist.
    // Revisit if Vercel adds SRI-compatible delivery mode.
    // Inline prefetch payloads into the page HTML to reduce waterfall requests
    // on navigation, improving LCP for App Router navigations (16.2+).
    prefetchInlining: true,
    // `appNewScrollHandler` is gone: it defaulted to true from 16.3, and 16.4
    // removed the option from ExperimentalConfig, so keeping it fails
    // type-checking (TS2353) and `next build`.
    // Enable the 'use cache' directive for Server Components. Allows
    // cache-eligible components to declare cacheTag() and cacheLife() hints
    // so Next.js can skip re-rendering on subsequent requests.
    useCache: true,
  },
  // Include CHANGELOG.md in the serverless function bundle so the
  // changelog page can read it at runtime (cache revalidation).
  // Top-level in Next.js 15+ (moved out of experimental).
  outputFileTracingIncludes: {
    '/changelog': ['../CHANGELOG.md'],
    // The play share-card route reads font files through a dynamic URL helper.
    // Include the exact assets explicitly, including metadata-ID variants, so
    // a deployed function never relies on the tracer inferring that helper.
    '/play/**/opengraph-image': [
      './src/assets/fonts/NotoSans-Regular.ttf',
      './src/assets/fonts/NotoSans-Bold.ttf',
      './src/assets/fonts/SpawnForgeArabic-Regular.ttf',
      './src/assets/fonts/NotoSansCJKjp-Regular.otf',
    ],
    '/play/**/opengraph-image/**': [
      './src/assets/fonts/NotoSans-Regular.ttf',
      './src/assets/fonts/NotoSans-Bold.ttf',
      './src/assets/fonts/SpawnForgeArabic-Regular.ttf',
      './src/assets/fonts/NotoSansCJKjp-Regular.otf',
    ],

  },
  // No server function ever reads the browser engine bundles from disk: they are
  // public assets served through the rewrites/headers below and the R2 CDN.
  // Any route whose dependency graph reaches a dynamic filesystem call (the
  // desktop bridge manager's existsSync/readFileSync probes, for one) makes
  // Next's tracer conservatively attach all four WASM variants to that
  // function, pushing it past Vercel's 250 MB uncompressed limit. #9707 excluded
  // them for /api/bridges/aseprite/execute only; /api/bridges/aseprite/status
  // shares the same bridge manager and failed the staging deploy the same way
  // (#10069). The exclusion is therefore global — a per-route list regresses the
  // moment a new route imports the bridge manager. These exclusions only affect
  // function traces; the same files remain deployed as public assets.
  outputFileTracingExcludes: {
    '*': ['./public/engine-pkg-*/**', './public/monaco/**'],
  },
  // Sandboxed-origin script transport (#8700, NEXT_PUBLIC_SCRIPT_ISOLATION=
  // 'sandboxed-origin'). The loader replaces the placeholder with scriptWorker.ts
  // bundled into ONE classic script, which the null-origin sandbox frame boots
  // from a blob: URL — it cannot load the bundler's chunks from this origin.
  // Registered for BOTH bundlers: webpack serves `next dev --webpack`, Turbopack
  // serves `next build` (including CI's bare `npx next build`). Without the
  // rule the placeholder ships as '' and loadSandboxWorkerSource() refuses it.
  // See src/lib/scripting/sandboxOrigin.ts and scripts/sandbox-worker-loader.cjs.
  turbopack: {
    rules: {
      [SANDBOX_WORKER_PLACEHOLDER]: {
        loaders: [SANDBOX_WORKER_LOADER],
        as: '*.js',
      },
      [EXPORTED_PLAYER_PLACEHOLDER]: {
        loaders: [EXPORTED_PLAYER_LOADER],
        as: '*.js',
      },
    },
  },
  webpack: (config) => {
    config.module.rules.push({
      test: SANDBOX_WORKER_PLACEHOLDER_RE,
      enforce: 'pre',
      use: [{ loader: SANDBOX_WORKER_LOADER }],
    });
    config.module.rules.push({
      test: EXPORTED_PLAYER_PLACEHOLDER_RE,
      enforce: 'pre',
      use: [{ loader: EXPORTED_PLAYER_LOADER }],
    });
    return config;
  },
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "img.clerk.com",
      },
      {
        protocol: "https",
        hostname: "gravatar.com",
      },
    ],
  },
  async headers() {
    return [
      // Non-CSP security headers for every route. CSP is supplied separately by
      // cspRouteRules (below) so the last-writer-wins ordering is explicit.
      {
        source: "/:path*",
        headers: securityHeaders,
      },
      // Content-Security-Policy rules, already ordered global-first so the
      // tightened /play + content-route overrides win under Next's
      // last-writer-wins semantics (#8612, #8634). Do NOT reorder by hand — the
      // ordering contract is owned and tested in src/lib/security/csp.ts.
      ...cspRouteRules,
      {
        // The code editor (#10687). The address carries the version.
        source: `/${CODE_EDITOR_ROOT}/:path*`,
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/engine-pkg-webgl2/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        source: "/engine-pkg-webgpu/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        source: "/engine-pkg-webgl2-runtime/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        source: "/engine-pkg-webgpu-runtime/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      // WASM-specific headers: correct MIME type + cross-origin isolation required
      // for SharedArrayBuffer (used by Bevy's multi-threaded workloads).
      // These match only .wasm files within each engine-pkg directory.
      // NOTE: In production, WASM is served by the R2 CDN at engine.spawnforge.ai
      // (infra/engine-cdn/worker.js sets COEP/COOP). These headers are the local
      // fallback for dev server and any non-CDN paths. vercel.json header entries
      // for engine-pkg were removed since R2 CDN is the canonical source.
      {
        source: "/engine-pkg-webgl2/:file*.wasm",
        headers: [
          { key: "Content-Type", value: "application/wasm" },
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
          { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        ],
      },
      {
        source: "/engine-pkg-webgpu/:file*.wasm",
        headers: [
          { key: "Content-Type", value: "application/wasm" },
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
          { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        ],
      },
      {
        source: "/engine-pkg-webgl2-runtime/:file*.wasm",
        headers: [
          { key: "Content-Type", value: "application/wasm" },
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
          { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        ],
      },
      {
        source: "/engine-pkg-webgpu-runtime/:file*.wasm",
        headers: [
          { key: "Content-Type", value: "application/wasm" },
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
          { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        ],
      },
    ];
  },
};

const finalConfig = withSentryConfig(withNextIntl(analyzer(withBotId(nextConfig))), {
  // Show all Sentry build output (source map upload warnings, etc.)
  silent: false,

  // Upload source maps for production builds
  org: process.env.SENTRY_ORG || "tristan-nolan",
  project: process.env.SENTRY_PROJECT || "spawnforge-ai",

  // Auth token for source map upload (set SENTRY_AUTH_TOKEN in env).
  // @sentry/nextjs's SentryBuildOptions.authToken doesn't accept an explicit
  // `undefined` under exactOptionalPropertyTypes; conditional spread omits
  // the key when unset (the plugin's own upload step reads
  // SENTRY_AUTH_TOKEN from the environment directly in that case anyway).
  ...(process.env.SENTRY_AUTH_TOKEN ? { authToken: process.env.SENTRY_AUTH_TOKEN } : {}),

  // Tree-shake Sentry logger statements to reduce bundle size (webpack only;
  // Turbopack handles this via its own dead-code elimination).
  webpack: {
    treeshake: {
      removeDebugLogging: true,
    },
  },

  // Route Sentry events through /monitoring to bypass ad-blockers.
  // Replaces the manual /api/sentry tunnel route.
  tunnelRoute: "/monitoring",

  // Source map configuration
  sourcemaps: {
    // Hide source maps from users in production
    deleteSourcemapsAfterUpload: true,
  },

  // Widen the upload scope to include WASM-related files
  widenClientFileUpload: true,
});

/** A function only for the phase: the code editor's files are needed to build and to develop, not to start. */
export default function config(phase: string) {
  if (phase === PHASE_PRODUCTION_BUILD || phase === PHASE_DEVELOPMENT_SERVER) copyCodeEditor(process.cwd());
  return finalConfig;
}
