# SpawnForge Production Support Handbook

## Audit Changelog

| Pass | Date | Changes | Rationale |
|------|------|---------|-----------|
| #1 | 2026-03-16 | Initial audit: created document, 11 tickets (PF-607 to PF-617) | Baseline operational readiness assessment |
| #2 | 2026-03-16 | Deepened runbooks with copy-pasteable commands; added dependency map, degraded mode behavior, capacity planning, disaster recovery, security incident playbook; corrected SLOs; reviewed all 11 tickets | Pass #1 had placeholder runbooks lacking actionable commands; missing DR/capacity/security sections |

---

## 1. Service Inventory

| Service | Provider | Purpose | Health Check | Critical? |
|---------|----------|---------|--------------|-----------|
| Web App | Vercel (Next.js 16) | Editor UI, API routes | `GET /api/health` | Yes |
| Database | Neon (PostgreSQL) | User data, projects, assets, cost logs | `SELECT 1` via health check | Yes |
| Authentication | Clerk | User auth, session management | HEAD `api.clerk.com/v1/jwks` | Yes |
| Payments | Stripe | Subscriptions, billing | Config check only (no live ping) | Yes |
| Error Tracking | Sentry | Error capture, tracing, replay | DSN format validation | No |
| Asset Storage | Cloudflare R2 | User assets, marketplace files | Config check (4 env vars) | No |
| Engine CDN | Cloudflare R2 + Worker | WASM binary delivery | HEAD `engine.spawnforge.ai/` | No |
| Rate Limiting | Upstash Redis | Distributed rate limiting | `EVAL return 1` via the limiter's own REST transport (read-only; billed per command; bounded by the shared fan-out budget) — `degraded` carries Upstash's error body when the command is refused or stalls | No |
| AI (Anthropic) | Anthropic API | Chat, scene generation | HEAD `api.anthropic.com` | No |
| AI (Meshy) | Meshy API | 3D model generation | Config check | No |
| AI (ElevenLabs) | ElevenLabs API | SFX/voice/music generation | Config check | No |

### Critical vs Non-Critical

Only **Database (Neon)** and **Clerk** trigger HTTP 503 on the health endpoint. All other services degrade gracefully -- the app remains usable without AI, payments, or asset storage.

---

## 2. Service Level Objectives (SLOs)

| Metric | Target | Measurement | Alert Threshold |
|--------|--------|-------------|-----------------|
| Availability | 99.9% (8.7h downtime/year) | Synthetic health monitor (`/api/cron/health-monitor`, every ~15 min, when activated — see `docs/guides/health-monitor-cron.md`). No external multi-region monitor exists yet (PF-607, § 11) | A non-healthy result is reported to Sentry and notifies the owner (no paging; see `docs/operations/incident-response.md`) |
| Health endpoint latency (p99) | < 3s | Sentry transaction traces | > 5s for 5 min |
| Homepage TTFB (p95) | < 1.5s | Web Vitals reporting | > 3s for 10% of sessions |
| LCP (p75) | < 2.5s | Web Vitals reporting | > 4s warning, > 6s critical |
| CLS (p75) | < 0.1 | Web Vitals reporting | > 0.25 |
| INP (p75) | < 200ms | Web Vitals reporting | > 500ms |
| WASM init (p95) | < 8s | Custom Sentry measurement | > 10s |
| API error rate (5xx) | < 1% | Sentry/Vercel analytics | > 2% for 5 min |
| AI generation success rate | > 95% | costLog table aggregation | < 90% for 15 min |
| DB query latency (p99) | < 500ms | Sentry spans | > 1s for 5 min |
| Deploy success rate | 100% | CD workflow outcomes | Any failure = investigate |

---

## 3. Dependency Map

```
User Browser
  |
  v
Vercel Edge (CDN, routing, headers)
  |
  +---> Next.js App (API Routes + SSR)
  |       |
  |       +---> Neon (PostgreSQL)      -- user data, projects, cost logs, credits
  |       |       (DATABASE_URL)
  |       |
  |       +---> Clerk (Auth)           -- session validation, user management
  |       |       (CLERK_SECRET_KEY, NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY)
  |       |
  |       +---> Stripe (Payments)      -- subscriptions, webhooks
  |       |       (STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET)
  |       |
  |       +---> Vercel AI Gateway      -- AI chat, scene generation (first choice when configured)
  |       |       (AI_GATEWAY_API_KEY, or the Vercel OIDC token on Vercel deployments)
  |       |
  |       +---> Anthropic API          -- direct path: used when the gateway is not configured,
  |       |                               and by AI routes that call Anthropic directly
  |       |       (ANTHROPIC_API_KEY)
  |       |
  |       +---> Meshy / ElevenLabs         -- AI asset generation (music via ElevenLabs, #9522)
  |       |
  |       +---> Cloudflare R2          -- asset upload/download (S3 API)
  |       |       (ASSET_R2_ACCESS_KEY_ID, ASSET_R2_SECRET_ACCESS_KEY, ASSET_BUCKET_NAME)
  |       |
  |       +---> Upstash Redis          -- distributed rate limiting
  |       |       (UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN)
  |       |
  |       +---> Sentry                 -- error tracking, tracing
  |               (SENTRY_DSN, via /api/sentry tunnel)
  |
  +---> Engine CDN (engine.spawnforge.ai)  -- WASM binary delivery
          Cloudflare Worker -> R2 bucket (spawnforge-engine)
```

### Failure Cascade Analysis

| If this goes down... | What breaks | What still works |
|---------------------|-------------|------------------|
| **Neon (Database)** | All authenticated operations, projects, save/load, marketplace, admin, cost tracking | Static pages, WASM engine (cached), local-only editing (no save) |
| **Clerk (Auth)** | Login, signup, all authenticated API routes, user tier checks | Public pages, health check, already-loaded editor sessions (until token expires) |
| **Stripe** | New subscriptions, plan changes, webhook processing | Existing users retain current tier, all editing features work |
| **Anthropic API** | AI chat, scene generation, compound AI actions | Manual editing, all non-AI features, asset import/export |
| **R2 (Assets)** | Asset upload/download, marketplace, private publication-snapshot mirror (play falls back to the Postgres snapshot) | Editor with local assets, WASM engine (separate CDN), playing published games |
| **Engine CDN** | New WASM loads for new visitors | Returning visitors with cached WASM; Vercel serves WASM from `/public/` when `NEXT_PUBLIC_ENGINE_CDN_URL` is unset (CD uploads to R2 only while the repository variable `R2_CDN_ENABLED` is `true`) |
| **Upstash Redis** | Distributed rate limiting (falls back to in-memory per-instance) | All features; rate limiting still works per-instance |
| **Sentry** | Error tracking, tracing, replay capture | All features; errors just go untracked |

---

## 4. Degraded Mode Behavior

### Database Down
- Health endpoint returns HTTP 503
- All `/api/*` routes requiring auth will fail (Clerk may still validate JWTs, but DB-dependent operations fail)
- Users already in the editor can continue editing locally but cannot save
- Mitigation: Neon has automatic failover; check Neon dashboard

### Auth Down
- Health endpoint returns HTTP 503
- New logins fail; existing sessions with valid JWTs may continue briefly
- `/dev` route (development bypass) still accessible
- Mitigation: Clerk has 99.99% SLA; check status.clerk.com

### AI Providers Down
- Health endpoint stays 200 (non-critical)
- AI chat shows error messages; manual editing fully functional
- Per-provider: if only one provider is down, other generation types still work

### CDN Down
- New users cannot load WASM engine
- Both loaders (`useEngine.getWasmBasePaths` for the editor, `loadPlayEngine.getPlayEngineBasePaths` for `/play`) fall through to the same-origin `/engine-pkg-*` copy served from `web/public/`, so a CDN outage degrades to a slower load rather than a broken page; `R2_CDN_ENABLED` is a GitHub repository variable that gates the CD upload AND selects which WASM URL `post-deploy-smoke.yml` probes (CDN when `true`, same-origin otherwise)
- Users with browser-cached WASM are unaffected

---

## 5. Runbooks

### 5.1 Complete Outage (Site Unreachable)

**Detection:** The synthetic health monitor (`/api/cron/health-monitor`, every ~15 min when activated — see `docs/guides/health-monitor-cron.md` before trusting its silence) reports a non-healthy result to Sentry, or a user reports it. No external synthetic monitor exists yet (PF-607).

**Verification:**
```bash
# From your local machine or a different network:
curl -sS -o /dev/null -w "HTTP %{http_code} | TTFB: %{time_starttransfer}s\n" \
  --max-time 10 https://spawnforge.ai/api/health

# Which build is live? (`vercel ls` prints `● Ready` for every row and cannot say)
curl -s https://www.spawnforge.ai/api/health | jq .commit
vercel rolling-release fetch --scope=<team> --cwd web   # currentDeployment = the base while a rollout is active
# The last CD run logged the rollback target as `Last-known-good production URL:`
gh run list --workflow=cd.yml --limit=3

# Check if it's a DNS issue:
dig spawnforge.ai +short
nslookup spawnforge.ai
```

**Mitigation:**
```bash
# 1. Check Vercel status page: https://www.vercel-status.com/
# 2. Check GitHub Actions for failed deploy:
gh run list --workflow=cd.yml --limit=5

# 3. If last deploy is the cause, rollback:
# Option A: Vercel Dashboard > Deployments > find last-known-good > "Instant Rollback"
#   (NOT "Promote to Production": under Rolling Releases a promote starts a staged
#   rollout of the old build, or no-ops while a rollout is active)
# Option B: Manual rollback via CLI (or dispatch cd.yml with rollback_production=<url>):
vercel rollback <last-good-deployment-url> --yes --scope=<team> --token=$VERCEL_TOKEN
#   Afterwards auto-assignment of production domains is OFF until a rolling release
#   completes (Instant Rollback side effect): CD's ensure-canary starts the next
#   rollout explicitly; if it cannot, undo by hand: vercel promote <fixed-url>

# 4. If Vercel itself is down, there is no self-remediation.
#    Post in #incidents: "Vercel outage affecting SpawnForge. Monitoring Vercel status page."
```

**Communication:**
- No paging service is configured — see `docs/operations/incident-response.md` for how the owner is notified
- Post in #incidents Slack channel, if one is configured in Sentry
- If user-facing for > 15 min, post a user-facing update (there is no manually updated status page; https://spawnforge.ai/health shows live status automatically)

**Resolution Verification:**
```bash
curl -sS https://spawnforge.ai/api/health | python3 -m json.tool
# Expect: {"status": "ok", ...}

# Run full smoke test:
gh workflow run post-deploy-smoke.yml -f target_url=https://spawnforge.ai
```

**Prevention:** PF-607 (synthetic monitoring), PF-614 (auto-rollback)

---

### 5.2 Database Outage

**Detection:** Health endpoint returns 503 with Database service "down". Sentry alert: "Database connection failure".

**Verification:**
```bash
# Check health endpoint for DB status:
curl -sS https://spawnforge.ai/api/health | python3 -c "
import sys, json
data = json.load(sys.stdin)
db = next((s for s in data['services'] if 'Database' in s.get('name','')), None)
print(f\"DB Status: {db}\" if db else 'DB service not found')
"

# Check Neon dashboard: https://console.neon.tech/
# Check Neon status: https://neonstatus.com/
```

**Mitigation:**
```bash
# 1. Verify DATABASE_URL is still valid in Vercel env:
vercel env ls --scope=<team> --token=$VERCEL_TOKEN | grep DATABASE

# 2. If Neon is down (check neonstatus.com), wait for recovery.
#    Neon serverless driver auto-reconnects. No manual restart needed.

# 3. If DATABASE_URL was rotated (e.g., branch reset):
#    Update in Vercel Dashboard > Settings > Environment Variables
#    Redeploy: vercel --prod --scope=<team> --token=$VERCEL_TOKEN

# 4. Test direct connectivity (requires psql or neon CLI):
#    neon connection-string --project-id <id>
```

**Communication:** Post in #incidents: "Database connectivity issue. Investigating. Users may be unable to save/load projects."

**Resolution Verification:**
```bash
curl -sS https://spawnforge.ai/api/health | python3 -c "
import sys, json; data = json.load(sys.stdin)
print('OK' if data['database'] == 'connected' else 'STILL DOWN')
"
```

**Prevention:** PF-616 (query monitoring), connection pool health tracking

---

### 5.3 Auth Service Outage

**Detection:** Health endpoint returns 503 or Clerk service shows "degraded"/"down".

**Verification:**
```bash
# Check Clerk status:
curl -sS https://api.clerk.com/v1/jwks -H "Authorization: Bearer $CLERK_SECRET_KEY" -o /dev/null -w "%{http_code}\n"
# Expect: 200

# Check Clerk status page: https://status.clerk.com/
```

**Mitigation:**
```bash
# 1. If Clerk is partially down, existing sessions with valid JWTs still work.
#    No action needed unless it persists > 30 min.

# 2. If Clerk keys were rotated:
#    - Get new keys from Clerk Dashboard
#    - Update CLERK_SECRET_KEY and NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY in Vercel
#    - Redeploy

# 3. For development/testing, /dev route bypasses auth entirely.
```

**Communication:** Post in #engineering-alerts: "Auth service degraded. New logins may fail. Existing sessions unaffected."

**Resolution Verification:**
```bash
curl -sS https://spawnforge.ai/api/health | python3 -c "
import sys, json; data = json.load(sys.stdin)
clerk = next((s for s in data['services'] if 'Clerk' in s.get('name','')), None)
print(f\"Clerk: {clerk['status']}\" if clerk else 'NOT FOUND')
"
```

---

### 5.4 WASM Engine Load Failure

**Detection:** Post-deploy smoke test fails on WASM binary check. Users report blank canvas.

**Verification:**
```bash
# Check WASM availability on CDN:
curl -sI --max-time 10 https://engine.spawnforge.ai/engine-pkg-webgl2/forge_engine_bg.wasm | head -5

# Check Vercel-hosted fallback:
curl -sI --max-time 10 https://spawnforge.ai/engine-pkg-webgl2/forge_engine_bg.wasm | head -5

# Check file size (should be ~15-40MB):
curl -sI https://engine.spawnforge.ai/engine-pkg-webgl2/forge_engine_bg.wasm | grep -i content-length
```

**Mitigation:**
```bash
# 1. If CDN is down but Vercel fallback works:
#    Temporarily unset NEXT_PUBLIC_ENGINE_CDN_URL in Vercel env vars and redeploy (the engine loads from /public/).
#    If the GitHub variable PLAYER_ORIGIN is set, delete it for the same window: the deployment stops otherwise (docs/operations/player-host.md).
#    Set the GitHub variable R2_CDN_ENABLED=false for the same window, or post-deploy-smoke keeps probing the dead CDN and reports the deploy failed.

# 2. If WASM is missing from both CDN and Vercel:
#    Check last successful CD run for WASM build artifacts:
gh run list --workflow=cd.yml --status=success --limit=3
#    Re-run CD workflow if needed:
gh workflow run cd.yml

# 3. If CDN Worker is misconfigured:
#    Check Cloudflare dashboard for engine-cdn worker
#    Worker source: infra/engine-cdn/worker.js (if infra/ exists, otherwise check R2 directly)
```

**Resolution Verification:**
```bash
curl -sS -o /dev/null -w "%{http_code}\n" \
  https://engine.spawnforge.ai/engine-pkg-webgl2/forge_engine_bg.wasm
# Expect: 200
```

---

### 5.5 AI Provider Failure

**Detection:** AI generation failure rate > 10% in 15 min window. Sentry alert: "AI generation failure spike".

**Verification:**
```bash
# Check Anthropic API:
curl -sI --max-time 5 https://api.anthropic.com | head -3

# Check health endpoint AI providers status:
curl -sS https://spawnforge.ai/api/health | python3 -c "
import sys, json; data = json.load(sys.stdin)
for s in data['services']:
    if 'AI' in s.get('name','') or 'Chat Backend' in s.get('name',''):
        print(f\"{s['name']}: {s['status']}\")
"

# Check Anthropic status: https://status.anthropic.com/
```

**Mitigation:**
```bash
# 1. If Anthropic is down, all AI features degrade. Manual editing still works.
#    Post in #engineering-alerts with ETA from status page.

# 2. If API key was invalidated:
#    - Rotate key in Anthropic console
#    - Update ANTHROPIC_API_KEY in Vercel env
#    - Redeploy

# 3. If cost anomaly triggered circuit breaker (PF-612 when implemented):
#    Check /admin/economics dashboard for spend spikes
#    Re-enable via admin override if spend was legitimate
```

---

### 5.6 Payment System Failure

**Detection:** Stripe webhook failures spike. Sentry alert: "Stripe webhook error".

**Verification:**
```bash
# Check Stripe status: https://status.stripe.com/
# Check webhook delivery in Stripe Dashboard > Developers > Webhooks
```

**Mitigation:**
```bash
# 1. Stripe webhook failures are automatically retried by Stripe (up to 72h).
#    No immediate action needed unless persistent.

# 2. If STRIPE_WEBHOOK_SECRET was rotated:
#    - Get new secret from Stripe Dashboard > Developers > Webhooks
#    - Update in Vercel env
#    - Redeploy

# 3. Existing subscriptions continue to work; only new signups/changes are affected.
```

---

### 5.7 Rate Limiting Exhaustion

**Detection:** Spike in 429 responses. Sentry breadcrumbs show rate limit triggers.

**Verification:**
```bash
# Test rate limiting on health endpoint:
for i in $(seq 1 35); do
  code=$(curl -sS -o /dev/null -w "%{http_code}" https://spawnforge.ai/api/health)
  echo "Request $i: HTTP $code"
done
# Should see 429 after 30 requests in 5 minutes
```

**Mitigation:**
```bash
# 1. Current rate limiting is in-memory per Vercel function instance.
#    Under DDoS, each instance has its own counter -- not truly distributed.
#    PF-610 addresses this with Upstash Redis.

# 2. For acute DDoS, use Vercel's Edge protection or Cloudflare in front.

# 3. To adjust limits, edit web/src/lib/rateLimit.ts:
#    rateLimitPublicRoute() defaults: 30 requests per 5 minutes per IP
```

---

### 5.8 Deployment Failure

**Detection:** CD workflow fails. GitHub Actions notification.

**Verification:**
```bash
# Check latest CD run:
gh run list --workflow=cd.yml --limit=3
gh run view <run-id> --log-failed
```

**Mitigation:**
```bash
# 1. Identify which job failed:
gh run view <run-id>

# Common failures:
# - Lint/TypeScript: Fix code, push new commit
# - WASM build: Check Rust toolchain, wasm-bindgen version (must be 0.2.127)
# - E2E tests: Check Playwright report artifact
# - Vercel deploy: Check VERCEL_TOKEN, project IDs

# 2. Production is NOT affected by a failed deploy -- it stays on the last good version.

# 3. If you need to force a redeploy of the last good code:
gh workflow run cd.yml
```

### 5.9 Trial Token Grant Failure

**Detection:** New users report 0 tokens or every AI panel locked right after
signup. Sentry issues on `/api/auth/webhook` (alert rule 3 in
`docs/sentry-alert-rules.md`), with `extra.context = trial-token-grant-failure`
on the event.

**Background:** the Clerk `user.created` webhook (`web/src/app/api/auth/webhook/route.ts`)
calls `grantTrialTokens(user.id)` (`web/src/lib/billing/trial-grant.ts`,
#7715) after `syncUserFromClerk`. One statement inserts a `credit_transactions`
row with `source = 'trial_grant'` and `reference_id = users.id`, and sets
`users.monthly_tokens = TRIAL_GRANT_TOKENS` only when that insert produced a
row. A grant failure is captured and rethrown; a transient error goes to the
route's in-memory retry queue, a permanent one answers 500 to Clerk.

**Verification:**
```sql
-- Very recent signups with no tokens at all: a non-zero count while the grant
-- is meant to be running is the symptom.
SELECT count(*) FROM users
WHERE monthly_tokens = 0 AND created_at > now() - interval '1 day';

-- Whether the audit row exists for one user (the arbiter of "already granted").
SELECT id, amount, created_at FROM credit_transactions
WHERE user_id = '<users.id>' AND source = 'trial_grant';
```

**Mitigation:**
```bash
# 1. Re-deliver the user.created event from the Clerk dashboard
#    (Webhooks -> endpoint -> the event -> Resend). Safe to replay: the grant
#    is idempotent at the database — the NOT EXISTS guard plus the partial
#    unique index idx_credit_txn_idempotent (drizzle/0002) insert at most one
#    trial_grant row per user, so a replay to an already-granted user is a no-op.

# 2. Or grant directly with a one-off script (internal users.id, never the Clerk id):
cd web && npx tsx -e "import('./src/lib/billing/trial-grant').then(m => m.grantTrialTokens('<users.id>'))"

# 3. If the failures are transient (Neon connection errors), the route's retry
#    queue replays the event on the next webhook delivery; check that recent
#    signups recover before granting by hand.
```

**What the tokens open:** a `starter` account with spendable tokens is treated
as `hobbyist` by the four AI gates — `effectiveTier` in
`web/src/lib/ai/tierAccess.ts`, applied by `assertAiAccess` on `/api/chat` and
`/api/game/decompose`, by the platform-key resolver, by
`createGenerationHandler`'s per-route `panel` check (every `/api/generate/*`
route, checked right after auth and before any token deduction — #7715 review
round 2; `voice/batch`, which calls `resolveApiKey` directly, runs the same
check through `panelTierGateResponse` in `web/src/lib/api/panelTierGate.ts`
before resolving a key), and by the editor's panel gate (the profile route ships
`spendableTokens` so the editor knows on first paint).

**Status polls are the exception, on purpose.** Every `*/status` poller runs
`panelTierGateResponseForPoll` instead, which does not read the live balance:
a `starter` that has HELD tokens (`monthlyTokens > 0 || addonTokens > 0`)
counts as `hobbyist` however many it has left, so creator-tier status routes
stay refused. A spent trial still qualifies, because the grant sets
`monthly_tokens` and spending only raises `monthly_tokens_used`. A `starter`
that never held tokens (a signup the grant never reached, every column 0) is
judged as `starter` and refused on hobbyist status routes too, as it was before
#7715. The poll gate is not an ownership check; the next step is. Every
status route that resolves a provider key (all but `music/status`, which
resolves none) then calls `verifyProviderJobOwner` with the authenticated user
and the polled `jobId`, after the poll gate and before `resolveApiKey` (#10262).
A confirmed miss (a job bound to another account, or never bound) answers
**404** with "We lost track of this generation, so it was stopped. Try
generating it again."; the poller treats that as terminal, fails the job and
refunds it. A failed lookup (a DB error, or the circuit breaker failing fast)
answers a retryable **503**, which the poller keeps polling through. The POST
routes bind each new job id to its creator before the response. Migration
0015 backfilled the jobs already in flight when this shipped (pending,
processing or downloading, under 24 hours old, from their `generation_jobs`
rows), except an id that more than one account had claimed, which stays
unbound. Two more kinds stayed unbound: pixel-art jobs, which have no
`generation_jobs` row, and jobs created after the migration ran and before the
new code was live. So a job whose bind write failed, an ambiguous id, a job older
than 24 hours at deploy, or one of those two gets the terminal 404 and the user
is refunded. A user reporting "We lost track of this generation" is that case;
generating again is the fix. The resolver, likewise, skips its tier and balance checks for a
zero-cost `STATUS_CHECK_OPERATION` call (the pollers and the QStash
`generation-complete` callback). The polled job was paid for when it was
created, and one generation can spend the whole grant (a tileset costs 50), so
the balance-aware rule would refuse every poll of it: the result would never
arrive, and the durable callback would finalize it as failed and refund it. The
same check had been locking out a paid hobbyist whose last generation took the
balance to exactly 0. A user whose grant
landed but who still sees every AI panel locked has a stale profile (reload) or
a balance of zero; the SQL above distinguishes the two. The Token Dashboard
labels a `starter` balance "Trial Remaining" with a one-time, does-not-renew
note and never shows "Next refill" for it — nothing refills a starter account.

**Abuse boundary (known, accepted):** the grant is exactly-once **per
account**. `users.email` is `NOT NULL UNIQUE` and `users.clerk_id` is unique
(`web/src/lib/db/schema.ts`), so one email address receives at most one trial
grant, enforced at the database. Nothing ties two accounts to one person: the
Clerk payload carries no IP or device signal and the repository captures none
(`sentryConfig.ts`'s `fingerprint` is Sentry error grouping, unrelated). A
determined abuser using disposable or multiple email addresses can collect one
grant per address. The blast radius is `TRIAL_GRANT_TOKENS` per fake account.
Detection of that pattern is tracked in #10235 and is deliberately not built
here.

---

## 6. Capacity Planning

### Current Limits

| Resource | Current Limit | Scaling Trigger | Action |
|----------|--------------|-----------------|--------|
| Vercel Serverless Functions | Pro: 1000 concurrent | > 700 concurrent avg | Upgrade to Enterprise or add edge caching |
| Neon Database | Free: 0.5 GiB storage, 1 compute | > 400 MiB storage | Upgrade to Pro (autoscaling) |
| Neon Compute | Free: 0.25 vCPU | p99 query > 500ms sustained | Upgrade, add read replicas |
| Cloudflare R2 | 10 GiB free storage | > 8 GiB used | Monitor via Cloudflare dashboard |
| R2 Bandwidth | 10 GiB free/month | > 8 GiB/month | Add caching, optimize WASM size |
| Anthropic API | Per-key rate limits | 429 responses > 5% | Request limit increase, add retry/backoff |
| Clerk | 10k MAU free | > 8k MAU | Upgrade to Pro plan |
| Stripe | No hard limits | N/A | N/A |
| Sentry | 5k errors/month free | > 4k errors/month | Increase sample rate filtering, upgrade plan |
| Upstash Redis | 10k commands/day free | > 8k commands/day | Upgrade to Pro |

### WASM Binary Size
- WebGL2 editor: ~20-30 MiB (after wasm-opt)
- WebGPU editor: ~25-35 MiB
- Runtime variants: ~15-25 MiB (stripped editor systems)
- Each deploy uploads 4 variants to R2 CDN

### Monitoring Recommendations
- **Synthetic health monitor** (`/api/cron/health-monitor`, every 15 min) — the only automated
  outage detector between deploys. It is inert until `CRON_SECRET` is set in production, and it
  inherits whatever `runAllHealthChecks()` reports. Activation, the evidence to attach, and the
  alert-path rehearsal: `docs/guides/health-monitor-cron.md` (#9118).
- Track R2 storage via Cloudflare Analytics
- Track Neon storage via Neon Dashboard metrics
- Track Vercel function invocations in Vercel Analytics
- Track Sentry event count in Sentry Settings > Subscription

---

## 7. Disaster Recovery

### Recovery Point Objective (RPO) / Recovery Time Objective (RTO)

| Data Store | Backup Method | RPO | RTO | Notes |
|-----------|---------------|-----|-----|-------|
| Neon PostgreSQL | Point-in-time recovery (PITR) | ~0 (WAL-based, continuous) | < 5 min | Neon retains 7 days of history (free) or 30 days (Pro). Restore via Neon console: Branches > Create from timestamp |
| Cloudflare R2 | No built-in versioning | Last upload | < 30 min (re-upload from source) | Asset files can be re-uploaded. WASM binaries regenerated from CI |
| Clerk | Managed by Clerk | N/A | N/A | User accounts managed externally. No backup needed from our side |
| Stripe | Managed by Stripe | N/A | N/A | Subscription data managed externally |
| Vercel | Git-based (deploy from any commit) | Last commit | < 10 min | Rollback via Instant Rollback (`vercel rollback`); a promote is not a rollback under Rolling Releases, and Instant Rollback turns domain auto-assignment off until undone |
| Code | GitHub (git) | Last push | Immediate | Protected main branch, PR reviews |

### Database Recovery Procedure
```bash
# 1. Go to Neon Console: https://console.neon.tech/
# 2. Select the SpawnForge project
# 3. Go to "Branches" tab
# 4. Click "Create Branch"
# 5. Select "From a point in time" and pick a timestamp BEFORE the incident
# 6. Name it "recovery-YYYY-MM-DD"
# 7. Get the new branch's connection string
# 8. Update DATABASE_URL in Vercel env vars to point to the recovery branch
# 9. Redeploy
# 10. Verify data integrity
# 11. Once confirmed, either:
#     a. Keep using the recovery branch (rename to main), or
#     b. Export data and import back to the original branch
```

### Full Environment Recovery (from scratch)
1. Clone repo from GitHub
2. Set up Neon database, run Drizzle migrations: `cd web && npx drizzle-kit push`
3. Configure all env vars in Vercel (see `web/src/lib/config/validateEnv.ts` for required list)
4. Build and deploy WASM: `gh workflow run cd.yml`
5. Upload WASM to R2 CDN (if R2_CDN_ENABLED)
6. Verify via smoke tests: `gh workflow run post-deploy-smoke.yml`

---

## 8. Security Incident Playbook

### 8.1 Auth Breach (Leaked Clerk Keys)

**Detection:** Unexpected user creation, suspicious session activity, or key detected in public repo.

**Immediate Actions (within 15 min):**
```bash
# 1. Rotate Clerk keys immediately:
#    - Clerk Dashboard > API Keys > Rotate
#    - Update in Vercel env:
#      CLERK_SECRET_KEY, NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY

# 2. Redeploy immediately:
gh workflow run cd.yml

# 3. Invalidate all active sessions:
#    Clerk Dashboard > Users > "Sign out all users" (if feature available)
#    Or: Clerk API to revoke sessions

# 4. Audit recent user activity:
#    Check Clerk Dashboard > Logs for suspicious sign-ups or session creation
```

**Communication:** Post in #incidents: "Security incident: Auth key rotation in progress. Users will need to re-login."

### 8.2 Database Credentials Leaked

**Immediate Actions:**
```bash
# 1. Rotate DATABASE_URL in Neon Console:
#    Project > Settings > Connection > Reset password

# 2. Update DATABASE_URL in Vercel env vars

# 3. Redeploy

# 4. Audit database for unauthorized access:
#    Check Neon query logs for unusual patterns
#    Check for new tables, dropped tables, or data exfiltration queries
```

### 8.3 API Key Exposure (AI Providers, Stripe)

**Immediate Actions:**
```bash
# 1. Rotate the exposed key in the provider's dashboard:
#    - Anthropic: console.anthropic.com > API Keys
#    - Stripe: dashboard.stripe.com > Developers > API Keys
#    - Meshy/ElevenLabs: respective dashboards (ElevenLabs covers SFX, voice AND music; see docs/guides/platform-keys.md)

# 2. Update in Vercel env vars

# 3. Redeploy

# 4. Check provider dashboards for unauthorized usage/spend
```

### 8.4 DDoS Attack

**Detection:** Spike in 429 responses, Vercel function timeouts, degraded health check latency.

**Immediate Actions:**
```bash
# 1. Check current rate limiting status:
curl -sS https://spawnforge.ai/api/health -w "\nHTTP: %{http_code} | Time: %{time_total}s\n"

# 2. Current rate limiting is per-instance in-memory (web/src/lib/rateLimit.ts).
#    Under sustained DDoS, this is insufficient.

# 3. Enable Vercel Firewall rules (Vercel Dashboard > Firewall):
#    - Block specific IPs or CIDR ranges
#    - Enable challenge mode for suspicious traffic

# 4. If attack targets engine.spawnforge.ai:
#    - Cloudflare Dashboard > Security > WAF > Create rule to block pattern
#    - Or: temporarily enable "Under Attack Mode" in Cloudflare

# 5. Health endpoint amplification (PF-609):
#    /api/health makes real network calls. Under DDoS, this amplifies to Neon/Clerk/CDN.
#    Temporary fix: Add response caching at Vercel Edge
```

### 8.5 Data Leak (User Data Exposed)

**Immediate Actions:**
1. Identify the scope: which data, which users, which endpoint
2. Fix the vulnerability (patch and deploy)
3. Audit access logs for exploitation evidence
4. If PII was exposed: prepare notification per applicable privacy law
5. Document in incident report

**Post-Incident:**
- Review all API routes for similar patterns
- Add/improve input validation
- Consider adding request logging (PF-613)

---

## 9. Environment Configuration

### Required Environment Variables (Production)

Source of truth: `web/src/lib/config/validateEnv.ts` (`REQUIRED_VARS`). App will not start in production without these.

| Variable | Service | Notes |
|----------|---------|-------|
| `DATABASE_URL` | Neon PostgreSQL | Connection string |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Clerk (client) | Must be `pk_live_*` in production — test keys break all auth |
| `CLERK_SECRET_KEY` | Clerk (server) | Must be `sk_live_*` in production |
| `STRIPE_SECRET_KEY` | Stripe | Payments |
| `STRIPE_WEBHOOK_SECRET` | Stripe webhooks | Webhook verification |
| `UPSTASH_REDIS_REST_URL` | Upstash Redis | Distributed rate limiting |
| `UPSTASH_REDIS_REST_TOKEN` | Upstash Redis | Distributed rate limiting |
| `ENCRYPTION_MASTER_KEY` | BYOK encryption | 64-hex-char key for AES-256-GCM BYOK key storage |

### Optional Environment Variables

Source of truth: `web/src/lib/config/validateEnv.ts` (`OPTIONAL_VARS`). App degrades gracefully without these. Rows marked † are provider keys that `OPTIONAL_VARS` does not list; their source of truth is `PLATFORM_KEY_ENV` in `web/src/lib/config/providers.ts`.

| Variable | Service | Default |
|----------|---------|---------|
| `ANTHROPIC_API_KEY` | Anthropic AI | (empty — AI Gateway OIDC preferred) |
| `NEXT_PUBLIC_APP_URL` | App URL | `http://localhost:3000` |
| `NEXT_PUBLIC_ENGINE_CDN_URL` | WASM CDN | (empty, uses local `/public/`) |
| `PLAYER_ORIGIN`, `NEXT_PUBLIC_PLAYER_BUILD` | Published-game player | (empty, `/play` runs games in our own page). The production deployment sets both for itself. Nobody adds them in Vercel: see `docs/operations/player-host.md` |
| `SENTRY_DSN` / `NEXT_PUBLIC_SENTRY_DSN` | Sentry | (empty, errors untracked) |
| `NEXT_PUBLIC_POSTHOG_KEY` | PostHog analytics | (empty) |
| `ASSET_R2_ACCOUNT_ID` | R2 asset storage | (empty) |
| `PLATFORM_MESHY_KEY` † | Meshy 3D gen | (empty — see `docs/guides/platform-keys.md`) |
| `PLATFORM_ELEVENLABS_KEY` † | ElevenLabs audio — SFX, voice AND music (#9522) | (empty — see `docs/guides/platform-keys.md`) |
| `ASSET_R2_ACCESS_KEY_ID` | R2 auth | (empty) |
| `ASSET_R2_SECRET_ACCESS_KEY` | R2 auth | (empty) |
| `PLAYER_R2_ACCESS_KEY_ID`, `PLAYER_R2_SECRET_ACCESS_KEY` | R2 key for the bucket `spawnforge-player` only. GitHub Actions secrets, not Vercel variables: only the production deployment uses them. See `docs/operations/player-host.md` | (empty; needed once the repository variable `PLAYER_ORIGIN` is set) |
| `ASSET_BUCKET_NAME` | R2 bucket | (empty) |
| `PROJECT_ASSETS_ENABLED` | Files stored with projects | (empty, off — see `docs/operations/project-assets.md`) |

---

## 10. Deployment Pipeline

### Pipeline Stages (cd.yml)

```
push to main
  |
  +---> [Parallel Quality Gates]
  |       Lint (eslint --max-warnings 0)
  |       TypeScript (tsc --noEmit)
  |       Web Tests (vitest run)
  |       MCP Tests (vitest run)
  |       WASM Build (4 variants: webgl2/webgpu x editor/runtime)
  |       Security Audit (cargo audit + npm audit)
  |
  +---> E2E Tests (Playwright, needs WASM build)
  |
  +---> [Optional] Upload WASM to R2 CDN (if R2_CDN_ENABLED=true)
  |
  +---> Deploy to Staging
  |
  +---> Deploy to Production
  |
  +---> [Triggered] Post-Deploy Smoke Tests
          - /api/health (200 + valid JSON)
          - / (200 + contains "SpawnForge")
          - /manifest.json (200)
          - WASM binary (200 + correct content-type)
```

### Rollback Procedure
```bash
# Option 1: Vercel Dashboard
# Deployments > select last-known-good > "Instant Rollback" (not "Promote" — see above)

# Option 2: CLI
vercel rollback <deployment-url> --yes --scope=<team> --token=$VERCEL_TOKEN
#   Then: auto-assignment of production domains is OFF until a rolling release
#   completes. CD's ensure-canary starts the next rollout explicitly; if it
#   reports it could not become the canary, undo by hand: vercel promote <fixed-url>

# Option 3: Re-run CD from a good commit
git log --oneline -10  # Find the last good commit
gh workflow run cd.yml --ref <good-commit-sha>
```

---

## 11. Monitoring Architecture

### Current State
- **Sentry**: Client-side (browser tracing + replay) and server-side error tracking
  - Client sample rate: 10% traces, 10% session replay, 100% error replay
  - Server sample rate: 10% traces
  - Tunnel: `/api/sentry` (bypasses ad-blockers)
  - Org: `tristan-nolan`, Project: `spawnforge-ai`
- **Health endpoint**: `/api/health` with 8 service checks (5s timeout each, 3s for external services)
- **Post-deploy smoke tests**: 4 checks run automatically after CD
- **Env validation**: Startup check for 8 required vars (`validateEnvironment()` in `web/src/lib/config/validateEnv.ts`)

### Where automated failures land

Three failure events used to produce nothing outside the Actions tab. Each one
now opens (or comments on) a GitHub issue, so this is the list to watch:

| Event | Issue title | Labels | Dedupe key |
|---|---|---|---|
| CD auto-rolled production back after a failed health check or smoke test | `Production auto-rollback fired: ...` | `ci-failure`, `priority-p0`, `area-infra` | `prod-rollback-auto` |
| Someone manually rolled production back (`gh workflow run cd.yml -f rollback_production=...`) | `Production was manually rolled back` | `ci-failure`, `priority-p0`, `area-infra` | `prod-rollback-manual` |
| The daily `Security Alerts` cron went red (unremediated Dependabot/CodeQL alerts, or a missing `SECURITY_ALERTS_TOKEN`) | `Security alert debt: ...` | `ci-failure`, `security`, `area-infra`, `priority-p1` | `security-alerts-cron` |
| Post-deploy smoke tests failed on the `workflow_run` path — i.e. production is broken *behind a green deploy* | `Production smoke tests are failing after a green deploy` | `ci-failure`, `priority-p0`, `area-infra` | `post-deploy-smoke` |

Watch `label:ci-failure` — every one of these carries it.

All four go through `scripts/notify-workflow-failure.sh`. Two properties matter
when responding:

- **Deduped by key.** A recurring failure (the daily cron especially) comments on
  the issue it already opened rather than filing a new one each time, so the
  comment count is the recurrence count. **Close the issue once the run is
  green** — a closed issue is what lets the next occurrence open a fresh one.
- **No silent skip.** These replaced Slack steps gated on
  `vars.SLACK_WEBHOOK_INCIDENTS != ''`, a repo variable that never existed. An
  empty-string guard *skips*, so those steps read like working alerting and had
  never fired. A missing input now fails the step red instead.

The `workflow_run` path is the one worth understanding: it fires only after CD
reported **success**, and a `workflow_run` conclusion is invisible from the CD
run's own status. Before this, a green deploy with broken production looked
entirely green.

### Gaps (Addressed by PF-607 through PF-617)
- No external synthetic monitoring (PF-607)
- No on-call rotation or paging, by decision — see `docs/decisions/2026-09-24-no-paging-or-on-call.md` and `docs/operations/incident-response.md` (PF-168, GH #7710)
- Health endpoint not rate-limited (PF-609)
- Rate limiting is per-instance, not distributed (PF-610)
- No client Web Vitals reporting (PF-611)
- No AI cost anomaly detection (PF-612)
- No structured log aggregation (PF-613)
- ~~No automated rollback (PF-614)~~ — shipped: `cd.yml`'s deploy-production job
  Instant-Rollbacks to the last-known-good deployment (`vercel rollback`, never a
  promote) when the production health check or smoke tests fail — unless a later
  merge already owns production, which is a superseded run, not an incident — and
  files the P0 issue in the table above
- Duplicate checkAuthentication() function (PF-615)
- No DB query monitoring (PF-616)
- No CDN cache metrics (PF-617)

---

## 12. Sentry Configuration Reference

### Alert Rules (To Be Created)

| Alert Name | Condition | Severity | Action |
|-----------|-----------|----------|--------|
| DB Connection Failure | `Database (Neon)` health check returns "down" 2x in 5 min | P0 | Notify #incidents (no page) |
| Auth Failure Spike | Clerk health check "down" for 5 min | P0 | Notify #incidents (no page) |
| 5xx Error Rate | > 2% of requests return 5xx for 5 min | P1 | Notify #incidents (no page) |
| AI Gen Failure Spike | AI provider errors > 10% for 15 min | P1 | Notify #incidents (no page) |
| WASM Load Failure | Custom measurement `wasm_init_time` errors > 5% | P1 | Notify #incidents (no page) |
| High LCP | p75 LCP > 4s for 30 min | P2 | Notify #engineering-alerts |
| Rate Limit Exhaustion | 429 responses > 20/min for 10 min | P2 | Investigate DDoS |
| Cost Anomaly | Hourly AI spend > 2x rolling 7-day avg | P2 | Notify + review |

### Sentry Tracing Configuration

```typescript
// Client: web/sentry.client.config.ts
tracesSampleRate: 0.1        // 10% of transactions
replaysSessionSampleRate: 0.1 // 10% of sessions
replaysOnErrorSampleRate: 1.0 // 100% of error sessions

// Server: web/sentry.server.config.ts
tracesSampleRate: 0.1         // 10% of server transactions
```

---

## 13. Vercel Skew Protection

Skew Protection prevents version mismatch between the JS client and server during rolling deployments. This is critical for SpawnForge: if the JS loader and WASM binary come from different deployments, the engine fails to initialise.

Next.js 14.1.4+ implements Skew Protection automatically — no code changes required. The project uses Next.js 16, so it is fully supported.

### Enable in the Vercel Dashboard

1. Go to **Vercel Dashboard** > **spawnforge** project > **Settings** > **Advanced**
2. Under **System Environment Variables**, enable **Automatically expose system environment variables**
3. Scroll to **Skew Protection** and enable the toggle
4. Set the maximum age (default: 24 hours — suitable for most sessions; increase to 7 days for safety)
5. **Redeploy** the latest production deployment for the change to take effect

Vercel then auto-injects two env vars on every build:
- `VERCEL_SKEW_PROTECTION_ENABLED=1`
- `VERCEL_DEPLOYMENT_ID=dpl_xxx`

Next.js uses these to attach `?dpl=<id>` to framework-managed requests (static assets, RSC fetches, prefetches), routing them to the same deployment that served the initial HTML.

### What it protects

| Request type | Protected automatically |
|---|---|
| JS/CSS bundles, framework chunks | Yes |
| RSC (React Server Component) fetches | Yes |
| Client-side route transitions | Yes |
| Prefetch requests | Yes |
| Custom `fetch()` from client components | No — must add `x-deployment-id` header manually |
| Full-page navigations (hard refresh) | No — Vercel serves latest deployment, client detects mismatch and reloads |
| WASM binary loads from `/engine-pkg-*` | No — these are static assets loaded imperatively by `useEngine.ts` |

### WASM binary version safety

The WASM binaries in `/public/engine-pkg-*/` are immutably cached (`Cache-Control: public, max-age=31536000, immutable`). Each deployment produces unique binary filenames (via wasm-bindgen content hashing). The JS loader (`useEngine.ts`) always fetches from the same deployment's public directory — so WASM and JS are always from the same build as long as the page was served by the same deployment. Skew Protection handles this correctly via the framework's asset pinning.

### Verify Skew Protection is active

After enabling and redeploying:
```bash
# Confirm Vercel has set the env var on the deployment
vercel env ls --scope=<team> | grep VERCEL_SKEW

# Check Vercel Monitoring dashboard for skew_protection = 'active' requests
# Dashboard > spawnforge > Monitoring > filter: skew_protection = 'active'
```

### The same toggle is a hard prerequisite for the docs deploy gate

Everything above this point is about Skew Protection on `spawnforge`. This
subsection is about a **second, unrelated** consumer of one of its setup steps,
and it is placed after that explanation deliberately — the protection table and
verification steps above describe Skew Protection only, not the docs gate.

Step 2 of *Enable in the Vercel Dashboard* (**Automatically expose System
Environment Variables**) is a **per-project** setting, and it must be enabled on
**`spawnforge-docs`** as well as `spawnforge`. Nothing in the repository can set
it.

It is what makes `VERCEL_GIT_COMMIT_SHA` available to the build. `apps/docs`
stamps that value into every page (`app/layout.tsx` → `lib/commit.ts` →
`<meta name="spawnforge-docs-commit">`), and `cd.yml`'s `Deploy Docs` job ends
with `scripts/post-deploy-docs-check.sh`, which **requires** the deployed page
to carry the commit the run just published — a healthy body proves only that
*something* is healthy, so the stamp is what proves the alias is serving *this*
build (lessons-learned #1; `/api/health`'s `commit` field is the web app's
equivalent).

With the toggle **off** on `spawnforge-docs`, the page stamps `unknown`, and
every docs deploy fails closed on:

```
the page reported no commit (no hex <meta name="spawnforge-docs-commit"> stamp)
... an older build, or one built without VERCEL_GIT_COMMIT_SHA
```

That is a correct refusal, not a false alarm — but retrying cannot fix it. Turn
the toggle on and redeploy. Do **not** work around it by adding
`VERCEL_GIT_COMMIT_SHA` as a project environment variable: that pins one SHA
into every future build, and the gate then fails permanently with the
"DIFFERENT build" diagnosis instead. To confirm without a deploy:

```bash
# The stamp must be hex, not 'unknown'
curl -s https://docs.spawnforge.ai/mcp | grep -o '<meta name="spawnforge-docs-commit"[^>]*>'
```

See also `apps/docs/README.md` → Environment Variables.

---

## 14. Known Technical Debt

| Item | Ticket | Risk | Impact |
|------|--------|------|--------|
| checkAuthentication() is dead code duplicate of checkClerk() | PF-615 | Low | Maintenance confusion |
| Rate limiting is in-memory per-instance | PF-610 | Medium | Ineffective under distributed load |
| Health endpoint makes real network calls without caching | PF-609 | Medium | DDoS amplification vector |
| No structured logging or log retention beyond Vercel limits | PF-613 | High | Cannot diagnose past incidents |
| No automated rollback on smoke test failure | PF-614 | Medium | Manual intervention needed |
| Sentry traces at 10% may miss intermittent issues | -- | Low | Increase if budget allows |

---

## 15. Incident Response Checklist

The incident-response process (severity model, first response, mitigation,
resolution) is defined once, in `docs/operations/incident-response.md`. Use the
runbooks in § 5 of this document for service-specific recovery. There is no
on-call rotation or paging — see
`docs/decisions/2026-09-24-no-paging-or-on-call.md`.
