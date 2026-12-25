// First: it has to listen before the router does.
import '@/lib/navigation/historySteps';
import * as Sentry from '@sentry/nextjs';
import { registerBotIdProtection } from '@/lib/security/botIdClient';
import {
  configureSentryFingerprinting,
  scrubSentryEvent,
  scrubSentryLog,
  scrubSentryMetric,
  scrubSentrySpan,
} from '@/lib/monitoring/sentryConfig';

const DSN = process.env.NEXT_PUBLIC_SENTRY_DSN;
const IS_PROD = process.env.NODE_ENV === 'production';

if (DSN) {
  Sentry.init({
    dsn: DSN,
    environment: process.env.NODE_ENV ?? 'development',
    release: process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA ?? 'local',

    // Dynamic sampling: keep AI-related traces at higher rate
    tracesSampler: ({ name }) => {
      if (name?.includes('/api/generate/') || name?.includes('/api/chat')) return 1.0;
      if (name?.includes('/api/')) return IS_PROD ? 0.2 : 1.0;
      return IS_PROD ? 0.1 : 1.0;
    },

    // PROFILING (PF-1053) — browser CPU profiles via the JS Self-Profiling API.
    // Same semantics as the server: 'trace' lifecycle ties profiling to the
    // sampled transactions the tracesSampler above produces, and the session
    // rate (evaluated ONCE at init, not per transaction) gates eligibility.
    // Non-zero is load-bearing — the default is 0, i.e. silently off.
    //
    // Browser profiling additionally needs the `Document-Policy: js-profiling`
    // response header (next.config.ts) or the API is unavailable and the
    // integration no-ops with no error. Chromium-only; other engines simply
    // produce no profiles. Both pinned by sentry-regressions.test.ts.
    //
    // LOCAL DEV: the 1.0 rate only applies if a DSN is present — this whole
    // init is gated on `if (DSN)`, so a checkout without NEXT_PUBLIC_SENTRY_DSN
    // never starts the profiler at all. If you HAVE pulled a DSN locally and
    // are profiling the WebGPU render loop in Chrome DevTools, the JS
    // Self-Profiling sampler competes with DevTools' own; unset
    // NEXT_PUBLIC_SENTRY_DSN for that session rather than editing this rate,
    // which is pinned non-zero on every branch.
    profileSessionSampleRate: IS_PROD ? 0.1 : 1.0,
    profileLifecycle: 'trace',

    // Tunnel handled by tunnelRoute in next.config.ts (bypasses ad-blockers)

    // SECURITY (audit 2026-05-30, F03/F04): no default PII; scrub residual
    // secrets/PII from every event before transmission. Session-replay text is
    // already masked (maskAllText, #8001). Migrated off the deprecated
    // `sendDefaultPii: false` to the exhaustive `dataCollection` opt-out (any
    // partial object re-enables PII via Sentry's permissive defaults; see
    // sentry.server.config.ts for the full rationale).
    dataCollection: {
      userInfo: false,
      cookies: false,
      urlQueryParams: false,
      httpHeaders: { request: false, response: false },
      httpBodies: [],
      genAI: { inputs: false, outputs: false },
      stackFrameVariables: false,
      // Also default-ON in @sentry v11 and absent until now: bound DB query
      // parameters / write payloads / result rows, GraphQL documents and
      // variables, and queue task arguments.
      databaseQueryData: false,
      graphQL: { document: false, variables: false },
      queues: false,
      // Added in @sentry 11.10: MCP request/response content recording.
      mcp: { inputs: false, outputs: false },
    },
    beforeSend: scrubSentryEvent,
    // @sentry v11 streams spans by default, so no transaction event is built
    // and spans are scrubbed by beforeSendSpan. Unlike the server and edge
    // configs, the browser has NO way into the static lifecycle: the
    // SENTRY_TRACE_LIFECYCLE env var is read only by @sentry/node and
    // @sentry/vercel-edge, and no config may set `traceLifecycle` in code. So
    // `beforeSendTransaction` is deliberately NOT set here: it could never
    // run, and v11's Client.init() would print a console.warn about it in
    // every user's browser on every page load. Both properties are pinned by
    // sentry-regressions.test.ts.
    beforeSendSpan: scrubSentrySpan,
    // Sentry Logs bypass beforeSend/scrubSentryEvent — scrub them on their own
    // pipeline so a stray Sentry.logger.* call can't leak secrets/PII. @sentry
    // v11 has no `enableLogs` switch: logs ship whenever the logger is called,
    // so this pin is unconditional (see sentry.server.config.ts for the full
    // rationale).
    beforeSendLog: scrubSentryLog,
    // Metrics are a THIRD pipeline with no enable flag either — the SDK stamps
    // user.id/email/name onto every metric, so this hook is what keeps them
    // inside the F03/F04 posture (see sentry.server.config.ts for the full
    // rationale).
    beforeSendMetric: scrubSentryMetric,

    integrations: [
      Sentry.browserTracingIntegration(),
      // ORDER IS LOAD-BEARING: browserProfilingIntegration must be registered
      // AFTER browserTracingIntegration. Profiles attach to transactions the
      // tracing integration creates; registered first, it has nothing to hook
      // and produces no profiles — with no error to signal it. Pinned by an
      // index-order assertion in sentry-regressions.test.ts.
      Sentry.browserProfilingIntegration(),
      // maskAllText: true prevents BYOK API keys and other sensitive input
      // values from being visible in Sentry session replays (#8001).
      Sentry.replayIntegration({ maskAllText: true, blockAllMedia: false }),
      // User feedback widget (PF-967 / #8956) — floating "Report a Bug" button
      // that lets users attach a description to a Sentry report.
      // colorScheme: 'system' follows the OS theme rather than forcing light/dark.
      // `id` is pinned so the #sentry-feedback rules in globals.css (z-index +
      // mobile inset, keeping the trigger clear of MobileToolbar/CookieConsent)
      // keep targeting the widget host element.
      // enableScreenshot: false — screenshots are a raw capture of the visible
      // page with no masking pipeline, unlike replays (maskAllText above,
      // #8001). ApiKeyManager renders a freshly-generated MCP key in plaintext
      // by design, so an unmasked screenshot could ship a live credential to
      // Sentry. Do not re-enable without a masking story for secret displays.
      Sentry.feedbackIntegration({
        colorScheme: 'system',
        id: 'sentry-feedback',
        showBranding: false,
        enableScreenshot: false,
      }),
    ],

    // Replay sampling
    replaysSessionSampleRate: IS_PROD ? 0.1 : 1.0,
    replaysOnErrorSampleRate: 1.0,
  });

  configureSentryFingerprinting();
}

// Vercel BotID (PF-975 / #8948) — see botIdClient.ts for the dormancy note and
// why registration lives in its own module: its wildcard path pattern pairs a
// slash with an asterisk, which trips a naive comment-stripping regex in
// sentry-regressions.test.ts.
//
// ORDER IS LOAD-BEARING: registerBotIdProtection() must be called AFTER
// Sentry.init(). botid/client/core monkey-patches addEventListener with its
// own addEL_hook which reads .tagName assuming a DOM element target. If BotID
// is registered first, Sentry's BrowserSession integration calls
// top.addEventListener (window) during init and triggers the hook, which
// crashes reading .tagName on null (SPAWNFORGE-AI-T).
registerBotIdProtection();

/**
 * Captures App Router navigation spans so client-side navigations appear
 * in Sentry traces. Without this, all SPA navigations are invisible.
 *
 * @see https://docs.sentry.io/platforms/javascript/guides/nextjs/manual-setup/#react-router-instrumentation
 */
export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
