/**
 * Factory for AI generation API route handlers (PF-316, PF-903).
 *
 * Eliminates ~80 lines of boilerplate per route by centralizing:
 *   auth → rate limit → parse body → validate → content safety → resolve key →
 *   deduct tokens → call provider → refund on failure → captureException
 *
 * Usage:
 *   export const POST = createGenerationHandler({
 *     route: '/api/generate/sfx',
 *     provider: 'elevenlabs',
 *     operation: 'sfx_generation',
 *     rateLimitKey: 'gen-sfx',
 *     validate: (body) => { ... return { prompt, durationSeconds }; },
 *     execute: async (params, apiKey) => { ... return responsePayload; },
 *   });
 */

import { NextRequest, NextResponse, after } from 'next/server';
import { authenticateRequest } from '@/lib/auth/api-auth';
import { resolveApiKey, ApiKeyError, type KeyRoute } from '@/lib/keys/resolver';
import type { Provider } from '@/lib/db/schema';
import { panelTierGateResponse } from './panelTierGate';
import { getTokenCost } from '@/lib/tokens/pricing';
import { captureException, sentryLogger } from '@/lib/monitoring/sentry-server';
import { checkBotIdGate } from '@/lib/security/botId';
import { rateLimitResponse } from '@/lib/rateLimit';
import { distributedRateLimit, aggregateGenerationRateLimit } from '@/lib/rateLimit/distributed';
import { sanitizePrompt } from '@/lib/ai/contentSafety';
import { refundTokens } from '@/lib/tokens/service';
import { holdsReservedTokens } from '@/lib/tokens/budget';
import { BUILD_STEP_HEADER, parseBuildStep } from '@/lib/tokens/buildStep';
import { cachedGenerate } from './responseCache';
import { runGenerationAgent, isGenerationAgentEnabled, GenerationTimeoutError } from './generationAgent';
import {
  API_MAX_DURATION_STANDARD_GEN_S,
  deriveGenerationStepTimeoutMs,
} from '@/lib/config/timeouts';
import { isQstashConfigured, publishGenerationCallback } from '@/lib/qstash/client';
import type { AsyncGenerationType } from '@/lib/generate/pollProviderStatus';
import { bindProviderJob } from '@/lib/generate/jobOwnership';
import { isProviderKilled } from '@/lib/flags/posthogFlags';
import { withGenerationMetrics } from '@/lib/monitoring/generationMetrics';
import { EmptyArtifactError } from '@/lib/generate/emptyArtifactError';
import { getCapabilityUnavailability, ROUTE_CAPABILITY, type ProviderCapability } from '@/lib/config/providers';
import { ErrorCode, redactedJson } from './errors';

/** Default initial delay before the first durable generation callback (PF-906). */
const DEFAULT_CALLBACK_DELAY_SECONDS = 30;

/**
 * Client-facing message for every 500. Raw `err.message` can carry server
 * internals — env var names ("Platform key not configured: ANTHROPIC_API_KEY"),
 * DB connection strings, provider request IDs — so it must never be returned to
 * the caller. The full error goes only to Sentry via captureException; the
 * client gets this opaque string and a 500 (#8597). ApiKeyError messages are
 * exempt: they are deliberately user-facing guidance returned as 402, not 500.
 * EmptyArtifactError is the second exemption — see {@link emptyArtifactResponse}.
 */
const GENERIC_500_MESSAGE = 'Generation failed due to a server error. Please try again later.';

/**
 * A provider answered 200 and delivered nothing. Reported as 503 with the
 * artifact-naming message rather than the generic 500, because:
 *
 * - the message is safe — `EmptyArtifactError` COMPOSES it from two static
 *   nouns, so no provider text or server internal can reach the client through
 *   it (the property that earns the exemption from GENERIC_500_MESSAGE);
 * - "the upstream provider is degraded" is what actually happened, and 503
 *   keeps it out of the generic error rate that alerts the owner.
 *
 * The metrics outcome is set to `empty_artifact` by the caller rather than left
 * to derive from the 503, which would file it under `provider_unavailable`
 * alongside real outages. Both 503s mean "try later" to the user and entirely
 * different things to whoever is investigating.
 *
 * `refunded` is passed rather than assumed. Both call sites refund before
 * formatting, but only when a platform deduction actually happened — a BYOK
 * request never charged anything, and a refund that itself throws is caught and
 * reported. Promising a refund in any of those cases is a support ticket.
 *
 * It takes the MESSAGE, not the error. Both call sites sit inside
 * `if (err instanceof EmptyArtifactError)`, and `spawnforge/no-raw-response-in-catch`
 * exempts a narrowed client-safe error's `message` but not the error object
 * itself — handing the whole error to a helper is how `err.cause.body` used to
 * ride out of a catch behind a narrowing that only justified the message.
 */
function emptyArtifactResponse(baseMessage: string, refunded: boolean): NextResponse {
  const message = refunded
    ? `${baseMessage}. Your tokens have been refunded — please try again.`
    : `${baseMessage}. Please try again.`;
  // `redactedJson`, not `NextResponse.json`. This helper is called FROM two
  // catch blocks, so it is the one place in this repo that exercises the
  // documented limit of `spawnforge/no-raw-response-in-catch`: the rule sees
  // the call site, not the construction inside the callee (#9736). The message
  // is safe by construction as described above; running it through the
  // redactor costs nothing and closes the limit here rather than only noting it.
  return redactedJson(
    { error: message, code: ErrorCode.SERVICE_UNAVAILABLE },
    { status: 503 }
  );
}

/**
 * Client-facing message when a provider is disabled via the PF-971 kill
 * switch (`provider-kill-switch-<provider>` PostHog flag). Generic on
 * purpose — same reasoning as GENERIC_500_MESSAGE, no internal flag/provider
 * plumbing leaked beyond the provider name already visible to the caller.
 */
const PROVIDER_UNAVAILABLE_MESSAGE = (provider: string) =>
  `Generation via ${provider} is temporarily unavailable. Please try again shortly.`;

/** Validation result: either the parsed params or an error response. */
type ValidateResult<T> =
  | { ok: true; params: T }
  | { ok: false; error: string; status?: number };

/** Configuration for a generation handler. */
export interface GenerationHandlerConfig<TParams, TResult> {
  /** Route path for Sentry context (e.g. '/api/generate/sfx') */
  route: string;

  /** Provider name for API key resolution. Static or computed from validated params. */
  provider: Provider | ((params: TParams) => Provider);

  /**
   * The editor panel that fronts this route, as spelled in
   * `PANEL_TIER_REQUIREMENTS` (`@/lib/ai/tierAccess`) — e.g. `'generate-model'`,
   * `'generate-sound'`. Required, deliberately: before this field existed the
   * only server-side tier check on a generation route was the resolver's
   * starter-balance check, so a real hobbyist account (balance aside) could
   * call a creator-gated route like `/api/generate/skybox` directly — a gap
   * `effectiveTier`'s trial mapping widened to any $0 starter signup (#7715
   * review round 2). Checked right after auth resolves the user, using
   * `effectiveTier(user.tier, spendableTokensOf(user))` — the same rule
   * `canAccessPanel` applies in the editor — and BEFORE the capability/kill
   * switch checks, the response cache, and any token deduction, so a locked
   * caller never spends rate-limit budget or a token on a request that was
   * always going to be refused. Making the field required means `tsc` names
   * any route that forgets it, rather than a gate that silently defaults open.
   */
  panel: string;

  /**
   * The capability this route serves (#9117). When it appears in
   * `UNAVAILABLE_CAPABILITIES`, every request is refused with 503
   * `SERVICE_UNAVAILABLE` — right after auth, before any token is deducted.
   * Optional override: when omitted the handler reads `ROUTE_CAPABILITY[route]`
   * from `lib/config/providers`, so a generate route cannot be left ungated by
   * forgetting this field (a test pins every route into that table).
   */
  capability?: ProviderCapability;

  /** Token operation name for pricing lookup. Static or computed from validated params. */
  operation: string | ((params: TParams) => string);

  /** Rate limit key prefix (user ID is appended) */
  rateLimitKey: string;

  /** Rate limit: max requests per window (default: 10) */
  rateLimitMax?: number;

  /** Rate limit: window in seconds (default: 300 = 5 minutes) */
  rateLimitWindowSeconds?: number;

  /** Field in the parsed body to pass through content safety (default: 'prompt') */
  promptField?: string;

  /**
   * Additional user-controlled free-text fields to run through the same
   * content-safety filter as `promptField`. Routes that forward secondary text
   * (e.g. `negativePrompt`, `artStyle`) to a generation provider must list those
   * fields here so they cannot bypass the blocklist/injection screen (#8650).
   * Each named field is checked only when present and a non-empty string.
   */
  secondaryPromptFields?: string[];

  /** Skip content safety check (for routes that don't have a text prompt) */
  skipContentSafety?: boolean;

  /** HTTP status code for successful responses (default: 200) */
  successStatus?: number;

  /**
   * Override the token cost with a dynamic value computed from validated params.
   * When provided, this replaces the static `getTokenCost(operation)` lookup.
   */
  tokenCost?: (params: TParams) => number;

  /**
   * Validate and extract typed params from the raw request body.
   * Return `{ ok: true, params }` or `{ ok: false, error, status }`.
   */
  validate: (body: Record<string, unknown>) => ValidateResult<TParams>;

  /**
   * Extract a small metadata object from params for billing records.
   * When omitted, params is passed directly — routes with large fields
   * (imageBase64, strings arrays) SHOULD provide this to avoid bloating
   * the token_usage.metadata JSONB column.
   */
  billingMetadata?: (params: TParams) => Record<string, unknown>;

  /**
   * Execute the provider call with validated params and resolved API key.
   * The return value is sent as the JSON response body.
   */
  execute: (params: TParams, apiKey: string, ctx: {
    userId: string;
    tier: string;
    usageId: string | undefined;
    tokenCost: number;
    /**
     * Which endpoint `apiKey` authenticates against (`ResolvedKey.route`):
     * `'gateway'` means build a Vercel AI Gateway client (`createGateway`, an
     * empty key meaning OIDC); `'direct'` means the provider's own SDK. Only
     * gateway-preferred capabilities (chat) can resolve either way, so only
     * their routes need to read it. Optional and additive.
     */
    keyRoute?: KeyRoute | undefined;
    /**
     * Abort signal wired to the generation agent's per-step wall-clock deadline.
     * Present when USE_GENERATION_AGENT or enforceRequestDeadline is enabled.
     * Routes SHOULD forward it to their provider client / `fetch` so a hung call
     * aborts deterministically before the function `maxDuration`. Optional and
     * additive: existing routes that ignore it are unaffected.
     */
    abortSignal?: AbortSignal;
  }) => Promise<TResult>;

  /**
   * Extract cache-relevant params from validated params. Only these fields
   * contribute to the cache key. Omit large binary fields (imageBase64, etc.)
   * and volatile fields (timestamps, request IDs).
   *
   * When omitted, caching is disabled for this route.
   */
  cacheKeyParams?: (params: TParams) => Record<string, unknown>;

  /** Override TTL for cached results (in seconds). Uses operation-based defaults if omitted. */
  cacheTtlSeconds?: number;

  /**
   * The route's Vercel `maxDuration` (seconds) — i.e. the value of the route's
   * `export const maxDuration`. The generation agent derives its per-step
   * wall-clock cap from this so the abort always fires BEFORE Vercel kills the
   * function (and the refund path runs). Defaults to
   * `API_MAX_DURATION_STANDARD_GEN_S` (60s) — the value 10 of the 13 generate
   * routes use — so a route that forgets to set it still gets an enforceable
   * timeout. Heavy routes (model, music = 180s) MUST set 180 here so the cap is
   * derived against their real budget.
   */
  maxDurationSeconds?: number;

  /**
   * Always enforce the route budget, including time spent before the provider
   * call, with the configured refund buffer reserved. Use for synchronous
   * providers that can otherwise outlive the host when the agent flag is off.
   */
  enforceRequestDeadline?: boolean;

  /**
   * Durable server-side callback config (PF-906, #8816). When set AND QStash is
   * configured, the factory publishes a self-rescheduling QStash callback after
   * a successful provider submission, so the `generation_jobs` row is finalized
   * + refunded server-side even if the user closes the tab.
   *
   * Fully additive and DORMANT by default: when `QSTASH_TOKEN` is unset nothing
   * is published and the response shape is unchanged. The factory cannot know
   * the opaque `TResult` shape, so the route declares how to extract the
   * provider job id and which enum type it is. Only async routes (a provider
   * task id + a status route) should set this.
   */
  asyncJob?: {
    /** generation_type enum member this route produces. */
    type: AsyncGenerationType;
    /**
     * Extract the provider job id from the execute result, or return null for a
     * synchronously-completed result (e.g. DALL-E inline) that needs no polling.
     */
    providerJobId: (result: TResult) => string | null;
    /** Initial callback delay in seconds (defaults to DEFAULT_CALLBACK_DELAY_SECONDS). */
    estimatedSeconds?: number | undefined;
  };

  /**
   * Extract the provider job id from a successful result for ownership
   * binding (#10262): the id is bound to the calling user, server-side,
   * BEFORE the response is sent — so the matching `/status` route can
   * refuse a poll from anyone else. Return null for a result that needs no
   * polling (e.g. a synchronous completion).
   *
   * Defaults to `asyncJob.providerJobId` when `asyncJob` is set, since both
   * extract the same id from the same result shape — most routes need only
   * one of the two. Set this explicitly when the route has no `asyncJob`
   * (e.g. pixel-art, which has no `generation_type` enum member and
   * therefore no durable QStash callback, but still exposes a status route
   * that accepts a caller-supplied jobId).
   */
  jobIdForOwnership?: (result: TResult) => string | null;
}

/**
 * Create a POST handler for an AI generation route.
 *
 * Handles the full billing pipeline:
 *   1. Authenticate via Clerk
 *   2. Distributed rate limiting
 *   3. Parse + validate request body
 *   4. Content safety filter on prompt
 *   5. Resolve provider/operation/token cost, check the PF-971 provider
 *      kill switch, then check the response cache
 *   6. Resolve API key + deduct tokens
 *   7. Execute provider call
 *   8. Refund tokens on provider failure
 *   9. Capture exceptions to Sentry
 */
export function createGenerationHandler<TParams, TResult>(
  config: GenerationHandlerConfig<TParams, TResult>
): (request: NextRequest) => Promise<NextResponse> {
  const {
    route,
    provider,
    panel,
    capability,
    operation,
    rateLimitKey,
    rateLimitMax = 10,
    rateLimitWindowSeconds = 300,
    promptField = 'prompt',
    secondaryPromptFields,
    skipContentSafety = false,
    successStatus = 200,
    tokenCost: tokenCostFn,
    billingMetadata: billingMetadataFn,
    validate,
    execute,
    cacheKeyParams,
    cacheTtlSeconds,
    maxDurationSeconds = API_MAX_DURATION_STANDARD_GEN_S,
    enforceRequestDeadline = false,
    asyncJob,
    jobIdForOwnership = asyncJob?.providerJobId,
  } = config;

  /**
   * After a successful provider submission, publish the durable QStash callback
   * (PF-906). The caller snapshots QStash availability for the request before
   * scheduling this callback; this no-ops unless `asyncJob` is declared and the
   * result carries a pollable provider job id. A publish failure is logged
   * to Sentry but NEVER fails the user's request — the client poller still
   * covers completion, and the response shape is unchanged.
   */
  async function maybePublishAsyncCallback(
    result: TResult,
    userId: string,
    usageId: string | undefined,
  ): Promise<void> {
    if (!asyncJob) return;

    let providerJobId: string | null;
    try {
      providerJobId = asyncJob.providerJobId(result);
    } catch (err) {
      captureException(err, { route, action: 'qstash_extract_job_id' });
      return;
    }
    if (!providerJobId) return;

    try {
      await publishGenerationCallback(
        {
          userId,
          providerJobId,
          type: asyncJob.type,
          tokenUsageId: usageId ?? null,
          attempt: 0,
        },
        { delaySeconds: asyncJob.estimatedSeconds ?? DEFAULT_CALLBACK_DELAY_SECONDS },
      );
    } catch (err) {
      captureException(err, { route, action: 'qstash_publish' });
    }
  }

  /**
   * Bind a just-issued provider job id to the calling user (#10262). Awaited
   * inline — never via `after()` — because the whole point is for the
   * binding to exist BEFORE the response (and the job id inside it) reaches
   * the client; a poll can arrive the instant the client has the id. No-ops
   * when the route declared no extractor, or the result carries no pollable
   * job id (a synchronous completion). `bindProviderJob` itself never throws.
   */
  async function maybeBindJobOwnership(
    result: TResult,
    userId: string,
    resolvedProvider: Provider,
  ): Promise<void> {
    if (!jobIdForOwnership) return;
    let providerJobId: string | null;
    try {
      providerJobId = jobIdForOwnership(result);
    } catch (err) {
      // No providerJobId here by definition — extracting it is what threw —
      // but the user is known, and an extractor that throws leaves THEIR job
      // unbound (so their own next poll answers 404). Report enough to find
      // them, matching the bind-failure catch below.
      captureException(err, { route, action: 'job_ownership_extract', userId });
      return;
    }
    if (!providerJobId) return;
    try {
      // `bindProviderJob` already never throws on its own (it reports a write
      // failure to Sentry and swallows it), but this call site never trusts
      // that from the outside: a failed bind must not turn this submit into a
      // 5xx. It does NOT save the job — with no binding row the owner's first
      // poll gets a terminal 404 and a refund — and it is not a security gap,
      // because an unbound id is refused to every caller.
      await bindProviderJob(userId, resolvedProvider, providerJobId);
    } catch (err) {
      captureException(err, { route, action: 'job_ownership_bind', providerJobId, userId });
    }
  }

  // Per-route enforceable step timeout: derived from this route's maxDuration so
  // the agent's abort always fires before Vercel kills the function. A 150s base
  // cap (the old bug) could never fire on a 60s route — this clamps it.
  const stepTimeoutMs = deriveGenerationStepTimeoutMs(maxDurationSeconds);

  // Run the provider call either inline (legacy default) or through the
  // deterministic generation agent (step + timeout caps) when the
  // USE_GENERATION_AGENT flag is on. Either way the result — and therefore the
  // response shape, usageId, and no-artifact→failed mapping the route encodes —
  // is identical; only the termination guarantees differ. Refund-on-failure
  // stays in the factory, so the async-refund contract is path-independent.
  const useAgent = isGenerationAgentEnabled();
  const submissionResponse = (
    result: TResult,
    durableSubmission: boolean,
  ): TResult | (TResult & { durable: true }) =>
    durableSubmission
      ? Object.assign(
          { ...(result as object) },
          { durable: true as const },
        ) as TResult & { durable: true }
      : result;
  const runExecute = (
    params: TParams,
    apiKey: string,
    ctx: { userId: string; tier: string; usageId: string | undefined; tokenCost: number; keyRoute: KeyRoute | undefined },
    requestDeadlineAt: number,
  ): Promise<TResult> => {
    if (!useAgent && !enforceRequestDeadline) {
      return execute(params, apiKey, ctx);
    }
    const remainingMs = enforceRequestDeadline ? requestDeadlineAt - Date.now() : stepTimeoutMs;
    if (remainingMs <= 0) {
      return Promise.reject(new GenerationTimeoutError(stepTimeoutMs));
    }
    return runGenerationAgent<TResult>({
      step: ({ signal }) => execute(params, apiKey, { ...ctx, abortSignal: signal }),
      timeoutMs: remainingMs,
    });
  };

  // Business metrics (PF-1053) wrap the whole handler so EVERY exit path — the
  // early 401/403/429 returns included — emits one sample. `mctx` is filled in
  // as each facet resolves and is read only after this function returns, so a
  // request rejected before a given step simply omits that facet: `tier` lands
  // right after auth (step 1) and is therefore present on almost every sample,
  // while provider/operation/tokenCost resolve during generation and are absent
  // on every pre-generation rejection. The wrapper fails open and returns the
  // response by identity.
  return withGenerationMetrics(route, async (request: NextRequest, mctx): Promise<NextResponse> => {
    const requestDeadlineAt = Date.now() + stepTimeoutMs;
    // 1. Authenticate
    const authResult = await authenticateRequest();
    if (!authResult.ok) {
      // Status alone is a lossy classifier for this branch: authenticateRequest
      // returns 403 for a BANNED account (which the classifier would file under
      // bot_blocked, hiding ban-evasion volume inside bot traffic) and 503 when
      // the user-sync path is degraded — a Neon circuit-breaker signal that the
      // classifier would file under provider_unavailable, raising an alert for an
      // AI-provider incident that isn't happening. Name the real cause here; 401
      // and anything else fall through to classifyGenerationOutcome().
      if (authResult.response.status === 403) mctx.outcome = 'banned';
      else if (authResult.response.status === 503) mctx.outcome = 'degraded';
      return authResult.response;
    }

    const userId = authResult.ctx.user.id;
    const tier = authResult.ctx.user.tier;
    mctx.tier = tier;

    // A step of a running build pays with the tokens that the build has reserved (#10035).
    const buildHeader = request.headers.get(BUILD_STEP_HEADER);
    const build = buildHeader === null ? null : parseBuildStep(buildHeader);
    if (buildHeader !== null && !build) {
      return NextResponse.json({ error: `Invalid ${BUILD_STEP_HEADER} header` }, { status: 400 });
    }
    const payer = build ? ([build] as const) : ([] as const);

    // 1a. Per-route panel tier gate (#7715 review round 2). The resolver's
    // starter-balance check was the only server-side tier enforcement a
    // generation route had, so a real hobbyist account (balance aside) could
    // call a creator-gated route directly, and `effectiveTier`'s trial mapping
    // widened that to a fresh $0 starter signup. `effectiveTier` applies the
    // SAME rule the editor's `canAccessPanel` uses, so a caller is refused here
    // exactly when its own panel would render `LockedPanelOverlay`. Checked
    // right after auth resolves the user and BEFORE the capability/kill-switch
    // checks, the response cache, and any token deduction, so a locked caller
    // never spends rate-limit budget or a token on a request that was always
    // going to be refused.
    // The check itself lives in `panelTierGateResponse` (the balance-aware
    // CREATE variant) so `voice/batch`, which resolves its key directly,
    // applies the SAME rule and body. Status pollers run the POLL variant,
    // `panelTierGateResponseForPoll`, which ignores the balance because the
    // job they read was already paid for; see `./panelTierGate`.
    const { user } = authResult.ctx;
    let tierDenied = panelTierGateResponse(panel, user);
    if (tierDenied && build) {
      // The tokens of a trial can all be in the reservation of its build. The header alone
      // proves nothing: a cached answer and a key of the person's own never reach the payment.
      try {
        if (await holdsReservedTokens(userId, build.reservationId)) {
          tierDenied = panelTierGateResponse(panel, { ...user, addonTokens: user.addonTokens + 1 });
        }
      } catch (err) {
        captureException(err, { route, action: 'read_reservation' });
        return redactedJson({ error: GENERIC_500_MESSAGE }, { status: 500 });
      }
    }
    if (tierDenied) {
      mctx.outcome = 'tier_required';
      return tierDenied;
    }

    // 1b. Declared-unavailable capability (#9117). Static config, checked as
    // soon as the caller is known and BEFORE BotID, both rate limits, body
    // parsing and content safety: a capability with no provisionable provider
    // can never succeed, so a refusal must not spend the user's aggregate
    // generation budget, resolve a key, or deduct a token. The body carries the
    // user-facing reason; the tracking issue rides in `details`, not the copy.
    const effectiveCapability = capability ?? ROUTE_CAPABILITY[route] ?? null;
    const unavailability = effectiveCapability ? getCapabilityUnavailability(effectiveCapability) : null;
    if (unavailability) {
      mctx.outcome = 'capability_unavailable';
      return NextResponse.json(
        {
          error: unavailability.reason,
          code: ErrorCode.SERVICE_UNAVAILABLE,
          details: { capability: effectiveCapability, issue: unavailability.issue },
        },
        { status: 503 }
      );
    }

    // 1c. BotID gate (PF-975 / #8948) — before ANY rate-limit consumption or
    // token deduction, so a blocked bot never spends either budget.
    const botIdResponse = await checkBotIdGate();
    if (botIdResponse) {
      // Stated explicitly rather than inferred from the 403: the auth branch
      // above now also returns 403 for a ban, so the status no longer maps to a
      // single cause on this route.
      mctx.outcome = 'bot_blocked';
      return botIdResponse;
    }

    // 2a. Aggregate rate limit across ALL generation routes (30 req / 15 min per user)
    const aggRl = await aggregateGenerationRateLimit(userId);
    if (!aggRl.allowed) return rateLimitResponse(aggRl.remaining, aggRl.resetAt);

    // 2b. Per-route rate limit (distributed via Upstash)
    const rl = await distributedRateLimit(
      `${rateLimitKey}:${userId}`,
      rateLimitMax,
      rateLimitWindowSeconds
    );
    if (!rl.allowed) return rateLimitResponse(rl.remaining, rl.resetAt);

    // 3. Parse request body
    let rawBody: Record<string, unknown>;
    try {
      const parsed = await request.json();
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 });
      }
      rawBody = parsed as Record<string, unknown>;
    } catch {
      return redactedJson({ error: 'Invalid JSON' }, { status: 400 });
    }

    // 4. Validate
    const validation = validate(rawBody);
    if (!validation.ok) {
      return NextResponse.json(
        { error: validation.error },
        { status: validation.status ?? 422 }
      );
    }
    const params = validation.params;

    // 5. Content safety filter.
    //
    // Screen every user-controlled free-text field — the primary `promptField`
    // and any `secondaryPromptFields` — so secondary text (negativePrompt,
    // artStyle, …) cannot bypass the blocklist/injection screen that protects
    // the primary prompt (#8650). Each field is checked only when present and a
    // non-empty string; rejected content fails the whole request 422.
    if (!skipContentSafety) {
      const paramRecord = params as Record<string, unknown>;
      const fieldsToScreen = [promptField, ...(secondaryPromptFields ?? [])];
      for (const field of fieldsToScreen) {
        const value = paramRecord[field];
        if (typeof value === 'string' && value.length > 0) {
          const safety = sanitizePrompt(value);
          if (!safety.safe) {
            // The blocklist/injection screen is the most security-relevant
            // rejection on this surface, and its 422 is indistinguishable from a
            // schema validation failure to the status classifier. Separate the
            // buckets so blocklist probing across the 12 routes is queryable.
            mctx.outcome = 'content_rejected';
            return NextResponse.json(
              { error: safety.reason ?? 'Content rejected by safety filter' },
              { status: 422 }
            );
          }
          // Replace with filtered version
          paramRecord[field] = safety.filtered ?? value;
        }
      }
    }

    // 6. Resolve provider, operation, and token cost
    let resolvedProvider: Provider;
    let resolvedOperation: string;
    let tokenCost: number;
    try {
      resolvedProvider = typeof provider === 'function' ? provider(params) : provider;
      resolvedOperation = typeof operation === 'function' ? operation(params) : operation;
      const rawCost = tokenCostFn ? tokenCostFn(params) : getTokenCost(resolvedOperation);
      tokenCost = Math.round(rawCost);
      if (!Number.isFinite(tokenCost) || tokenCost < 0) {
        captureException(new Error(`Invalid token cost: ${rawCost}`), { route });
        return NextResponse.json({ error: 'Internal pricing error' }, { status: 500 });
      }
    } catch (err) {
      captureException(err, { route, action: 'resolve_billing_params' });
      return redactedJson({ error: 'Internal pricing error' }, { status: 500 });
    }
    mctx.provider = resolvedProvider;
    mctx.operation = resolvedOperation;
    // NOTE: mctx.tokenCost is deliberately NOT set here. `generation.tokens_charged`
    // means tokens ACTUALLY charged, and at this point nothing has been. It is set
    // only where a platform deduction really happens — immediately after
    // resolveApiKey returns a usageId. That marker is what distinguishes a real
    // charge from the two paths that resolve a cost but never spend it: a cache HIT
    // (6c re-serves a prior result without invoking the factory at all) and BYOK
    // (resolver.ts returns no usageId when the user supplies their own key).
    // Setting it here billed both to the metric, overstating consumption by the
    // entire cached-traffic volume and diverging from the Stripe billing meter.

    // 6b. Provider kill switch (PF-971 / #8952). Checked immediately after the
    // provider resolves and BEFORE any cache lookup or token deduction, so a
    // killed provider costs the caller nothing on either path. Fails open:
    // dormant unless PostHog flag evaluation is configured, and any
    // evaluation failure resolves to "not killed" (see posthogFlags.ts).
    if (isProviderKilled(resolvedProvider)) {
      // Lifecycle signal, not per-request noise: a killed provider is a rare,
      // operator-driven state change worth a searchable Sentry Logs entry
      // (PF-967 / #8956), distinct from the exception-tracking captureException
      // calls elsewhere in this file.
      sentryLogger.warn('provider kill switch tripped', { route, provider: resolvedProvider });
      // Stated explicitly rather than inferred from the 503, which the auth
      // branch above now also returns for a degraded DB.
      mctx.outcome = 'provider_unavailable';
      return NextResponse.json(
        { error: PROVIDER_UNAVAILABLE_MESSAGE(resolvedProvider) },
        { status: 503 }
      );
    }

    // 6c. Check response cache (before token deduction — cache hits are free)
    if (cacheKeyParams) {
      const cacheParams = cacheKeyParams(params);
      // Captured on a cache MISS so the durable callback can be published after
      // cachedGenerate returns (a cache HIT is a re-served prior result — no new
      // provider job, so nothing to poll).
      let cacheMiss: { result: TResult; usageId: string | undefined } | undefined;
      // Set only by a refund that actually completed. The deduction happens
      // inside the cachedGenerate closure, so the outer catch that formats the
      // response cannot see it any other way.
      let tokensRefunded = false;
      try {
        const cacheResult = await cachedGenerate<TResult>(
          resolvedOperation,
          cacheParams,
          async () => {
            // Cache miss — deduct tokens and execute provider call
            // This runs only on cache miss — deduct tokens and execute
            const metadata = billingMetadataFn ? billingMetadataFn(params) : (params as Record<string, unknown>);
            // Pass the resolved capability (#9523) so gateway-routed capabilities
            // (image/embedding) resolve AI_GATEWAY_API_KEY instead of the
            // provider's PLATFORM_* var. `effectiveCapability` is the same value
            // the unavailability gate computed above (step 1b); `?? undefined`
            // keeps the direct 5-arg route for a route with no declared capability.
            const resolved = await resolveApiKey(
              userId,
              resolvedProvider,
              tokenCost,
              resolvedOperation,
              metadata,
              effectiveCapability ?? undefined,
              ...payer
            );
            const apiKey = resolved.key;
            const keyRoute = resolved.route;
            const usageId = resolved.usageId;
            // Charged for real (see the note at mctx.provider) — cache MISS only.
            if (usageId !== undefined) mctx.tokenCost = tokenCost;

            try {
              const generated = await runExecute(params, apiKey, { userId, tier, usageId, tokenCost, keyRoute }, requestDeadlineAt);
              await maybeBindJobOwnership(generated, userId, resolvedProvider);
              cacheMiss = { result: generated, usageId };
              return generated;
            } catch (err) {
              // Refund tokens on provider failure
              if (usageId) {
                try {
                  await refundTokens(userId, usageId);
                  tokensRefunded = true;
                  sentryLogger.info('token refund issued', { route, usageId });
                } catch (refundErr) {
                  captureException(refundErr, { route, action: 'refund', usageId });
                }
              }
              throw err;
            }
          },
          { ttlSeconds: cacheTtlSeconds, userId }
        );

        // Copied to a const before it is tested: `cacheMiss` is a `let`
        // assigned inside the `cachedGenerate` closure, so TypeScript discards
        // any narrowing of it at every later read. Aliased-condition narrowing
        // only carries through `durableSubmission` when the variable behind the
        // condition is itself a const.
        const miss = cacheMiss;
        const durableSubmission =
          !cacheResult.cached && miss !== undefined && asyncJob !== undefined && isQstashConfigured();
        if (durableSubmission) {
          // Run the durable publish post-response: `after()` keeps the Vercel
          // function alive so the publish never adds latency to — or can fail —
          // the submit. maybePublishAsyncCallback is self-guarded (never throws),
          // safe to fire-and-forget. Gated on asyncJob + QStash so the dormant
          // path (and every non-async route) never touches `after()` at all —
          // `after()` requires a request scope, which only exists at runtime.
          const { result: missResult, usageId: missUsageId } = miss;
          after(() => maybePublishAsyncCallback(missResult, userId, missUsageId));
        }

        const headers: Record<string, string> = {
          'X-Cache': cacheResult.cached ? 'HIT' : 'MISS',
        };
        // A cache hit did not arm a new durable callback, so it deliberately
        // retains the legacy response shape and client polling cadence.
        const responseResult = cacheResult.cached
          ? cacheResult.result
          : submissionResponse(cacheResult.result, durableSubmission);
        return NextResponse.json(responseResult, { status: successStatus, headers });
      } catch (err) {
        if (err instanceof ApiKeyError) {
          return redactedJson({ error: err.message, code: err.code }, { status: 402 });
        }
        if (err instanceof EmptyArtifactError) {
          // The two nouns as structured extras, not just inside the message —
          // Sentry groups on the message, so "which artifact" is only a
          // searchable facet if it is sent as one.
          captureException(err, {
            route,
            generationType: err.generationType,
            artifact: err.artifact,
          });
          mctx.outcome = 'empty_artifact';
          return emptyArtifactResponse(err.message, tokensRefunded);
        }
        captureException(err, { route });
        return redactedJson({ error: GENERIC_500_MESSAGE }, { status: 500 });
      }
    }

    // 6d. No caching — original path: resolve key, deduct, execute
    let apiKey: string;
    let keyRoute: KeyRoute | undefined;
    let usageId: string | undefined;

    try {
      const metadata = billingMetadataFn ? billingMetadataFn(params) : (params as Record<string, unknown>);
      // Pass the resolved capability (#9523) — see the cached path above. Same
      // `effectiveCapability ?? undefined` so gateway-routed capabilities resolve
      // AI_GATEWAY_API_KEY and capability-less routes keep the direct route.
      const resolved = await resolveApiKey(
        userId,
        resolvedProvider,
        tokenCost,
        resolvedOperation,
        metadata,
        effectiveCapability ?? undefined,
        ...payer
      );
      apiKey = resolved.key;
      keyRoute = resolved.route;
      usageId = resolved.usageId;
      // Charged for real (see the note at mctx.provider) — uncached path.
      if (usageId !== undefined) mctx.tokenCost = tokenCost;
    } catch (err) {
      if (err instanceof ApiKeyError) {
        return redactedJson({ error: err.message, code: err.code }, { status: 402 });
      }
      // A non-ApiKeyError here is a server-side failure (missing platform key,
      // DB error, etc.). Re-throwing surfaced it as an uninstrumented unhandled
      // rejection with no Sentry signal and a generic framework 500. Convert it
      // to a structured 500 and alert Sentry, mirroring the cached path (#8597).
      captureException(err, { route });
      return redactedJson({ error: GENERIC_500_MESSAGE }, { status: 500 });
    }

    try {
      const result = await runExecute(params, apiKey, { userId, tier, usageId, tokenCost, keyRoute }, requestDeadlineAt);
      await maybeBindJobOwnership(result, userId, resolvedProvider);
      // Run the durable publish post-response (see cached path). Same asyncJob +
      // QStash gate so the dormant/non-async path never touches `after()`.
      const durableSubmission = asyncJob !== undefined && isQstashConfigured();
      if (durableSubmission) {
        after(() => maybePublishAsyncCallback(result, userId, usageId));
      }
      return NextResponse.json(submissionResponse(result, durableSubmission), { status: successStatus });
    } catch (err) {
      // Refund tokens on provider failure. Tracked rather than inferred from
      // `usageId`: BYOK leaves it undefined (nothing was charged) and the refund
      // itself can throw, and neither case may promise the user their tokens back.
      let tokensRefunded = false;
      if (usageId) {
        try {
          await refundTokens(userId, usageId);
          tokensRefunded = true;
          sentryLogger.info('token refund issued', { route, usageId });
        } catch (refundErr) {
          captureException(refundErr, { route, action: 'refund', usageId });
        }
      }
      if (err instanceof EmptyArtifactError) {
        captureException(err, {
          route,
          generationType: err.generationType,
          artifact: err.artifact,
        });
        mctx.outcome = 'empty_artifact';
        return emptyArtifactResponse(err.message, tokensRefunded);
      }
      captureException(err, { route });
      return redactedJson({ error: GENERIC_500_MESSAGE }, { status: 500 });
    }
  });
}
