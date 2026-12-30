# ADR: Opus 4.7 Deep-Generation Tier

**Status:** Proposed
**Date:** 2026-04-24
**Tickets:** PF-741 (#8496)
**Deciders:** Engineering
**Review date:** 2026-05-08 (after 7-day canary)

## Context

Primary generation model is Sonnet 4.6 (`AI_MODEL_PRIMARY` in `web/src/lib/ai/models.ts`). It handles:

- **Chat turns** in the editor (latency-sensitive, conversational)
- **Deep generation**: GDD authoring (`gddGenerator.ts`), world building (`worldBuilder.ts`), cutscenes (`cutsceneGenerator.ts`) — single-shot requests where users wait seconds to minutes for a complete document

Deep generations have different constraints than chat:
- **Quality matters more than latency.** A higher-fidelity GDD saves the user from re-prompting.
- **Users are already in a waiting state.** A 30–60s wait for Opus isn't worse than a 20s wait for Sonnet if the output is meaningfully better.
- **Volume is low relative to chat.** Cost multiplier is bounded.

Opus 4.7 (`claude-opus-4-7`) is Anthropic's deepest-reasoning model. It's not the right pick for chat — too slow, too expensive per token — but it's a plausible upgrade for the three surfaces above.

## Options

### A) Sonnet everywhere (status quo)
- **Pros:** Single-model simplicity, predictable cost
- **Cons:** Leaves quality on the table for deep generations; competitors moving to Opus-tier for similar surfaces

### B) Opus everywhere for deep generation (default on)
- **Pros:** Maximum quality uplift
- **Cons:** Unbounded cost exposure; no data on whether users notice the difference

### C) Opus behind a feature flag with canary + decision memo (this ADR)
- **Pros:** Measurable A/B, bounded cost exposure during eval, clean rollback
- **Cons:** Adds a flag to maintain

## Decision

**Ship option C.** Add `AI_MODEL_DEEP = 'claude-opus-4-7'` and route the three deep-generation surfaces through `getDeepGenerationModel()`, which reads `NEXT_PUBLIC_USE_DEEP_GENERATION`. Default off. Emit `ai_deep_generation_eval` to PostHog on every call so both arms of the A/B are observable.

## Rollout

1. **Day 0:** Ship the code with flag default off. Verify `ai_deep_generation_eval` fires with `deepTierEnabled: false` for 100% of deep generations.
2. **Day 1:** Flip flag on for 10% of paid users via environment-based routing (Vercel environment variable split between preview/canary domains — no code change required).
3. **Days 2–7:** Monitor:
   - Token cost delta per generation (Opus vs Sonnet on the same surface)
   - Downstream publish rate (users who generate → publish within 48h)
   - User-reported quality signals from support channels
4. **Day 8:** Write the review-date update to this ADR with one of:
   - **Default on for paid tiers:** if publish rate lifts ≥ 5% and cost fits within AI budget
   - **Keep off:** if lift is < 3% or cost exceeds budget
   - **Narrow scope:** if lift concentrates on one of the three surfaces

## Consequences

### Positive
- Cheap, reversible experiment
- Data-driven decision rather than gut feel
- Surface-level isolation: chat path is untouched

### Negative / accepted
- One new feature flag to maintain for 7+ days
- PostHog event volume grows by ~N/day where N = daily deep-generation count
- If flipped on, cost exposure is real — mitigation is the canary

### Risks
- **Latency regression:** Opus is ~2x slower single-shot. User-facing copy on GDD/world/cutscene should already indicate a progress state; re-verify during canary.
- **Cache invalidation:** Deep-tier generations are unique-per-prompt and not cached across users, so prompt caching savings apply regardless of model. No cache churn expected.

## Follow-ups (separate tickets)

- PF-739 (1h extended cache TTL) — independent optimization
- PF-740 (MCP Streamable HTTP) — unrelated
- Hardcoded-model-string cleanup flagged in `HARDCODED_AUDIT.md` — mechanical refactor, not blocking

## Addendum: PostHog override (PF-971 / #8952)

The environment-variable canary above required a Vercel env split between
preview/canary domains for anything finer than a global on/off. PF-971 adds a
`deep-generation-tier` PostHog flag (`web/src/lib/flags/posthogFlags.ts`,
`getBooleanFlag()`) that `isDeepTierEnabled()` consults as an override on top
of `NEXT_PUBLIC_USE_DEEP_GENERATION` — same rollout intent as this ADR, but
targetable per-tier (via the `tier` property, safe subset only — see the
evaluator's doc comment) without a redeploy.

The authoritative decision point is SERVER-side: `/api/chat` re-derives the
model for validated deep-gen surfaces via
`isDeepTierEnabled({ tier: auth.ctx.user.tier })`, because the evaluator only
runs where `POSTHOG_PERSONAL_API_KEY` exists. The client-side
`getDeepGenerationModel()` call in the generators reflects the env gate only
and serves as the analytics tag + request hint; the server's derivation wins.
The cache is warmed once per server start from `instrumentation.ts`
`register()` so cold instances evaluate real flag state.

The evaluator is DORMANT unless both `POSTHOG_PERSONAL_API_KEY` and
`NEXT_PUBLIC_POSTHOG_KEY` are set (see `CLAUDE.md` "Optional feature flags").
Absent either, `isDeepTierEnabled()` behaves exactly as this ADR describes —
zero change to the rollout mechanics above. The same evaluator also backs a
per-provider kill switch (`provider-kill-switch-<provider>`) consumed by
`createGenerationHandler`, unrelated to the deep-tier decision but sharing the
same fail-open infrastructure.

## Addendum: Claude 5 migration (PF-1216 / #9339, 2026-09-02)

**The model ids in this ADR are now historical.** `AI_MODEL_PRIMARY` is
`claude-sonnet-5` and `AI_MODEL_DEEP` / `AI_MODEL_PREMIUM` are `claude-opus-5`.
Nothing about the decision above changes: the deep tier is still one flagged
alias of the premium model, still routed through `getDeepGenerationModel()`,
still default off, still re-derived server-side in `/api/chat`. Only the two
strings moved. The 4.x ids stay exported as `AI_MODEL_PRIMARY_4X` /
`AI_MODEL_PREMIUM_4X` and stay in every backend `MODEL_MAP`, so reverting the
tier to Opus 4.8 is a one-line edit in `models.ts`.

`AI_MODEL_FAST` deliberately stays on Haiku 4.5. There is no Haiku 5 in the
installed provider's model union, and Haiku 4.5 is the one chat model we route
that still needs the legacy thinking shape (below).

### The part that is not a rename

A separate ticket, #9626 (shipped in #9650, just ahead of this migration),
fixed a live HTTP 400 — this migration did not fix it, and does not re-claim
it. `spawnforgeAgent.ts` and `aiSdkAdapter.ts` emitted
`thinking: { type: 'enabled', budgetTokens: 10000 }` gated on the BACKEND
(`isDirectBackend`) and never on the model, and
`providerOptions.anthropic.effort` was forwarded from the request body for any
creator/pro caller with no model check at all. There is no single literal that
is valid across the models this app routes:

| Model | `thinking` shape | `effort` |
|---|---|---|
| Claude 5 family, Opus 4.7/4.8, Sonnet 4.6 | `{ type: 'adaptive' }` | accepted |
| Haiku 4.5 and earlier | `{ type: 'enabled', budgetTokens }` | **rejected (400)** |

Claude 4.7+ rejects `type: 'enabled'`; Haiku 4.5 rejects `adaptive`. #9650 put
both decisions in one table in `web/src/lib/ai/models.ts` (`thinkingModeFor()`,
`supportsEffort()`), with an unmapped model resolving to "send no `thinking`
field" — a silent no-op rather than a 400. `models.test.ts` fails if any model
the product actually ships lands on that default, so the fail-safe cannot
quietly become the answer.

This migration (#9339) builds on that table rather than re-deriving it:
`anthropicThinkingOption()` wraps `thinkingModeFor()` into the single
`providerOptions.anthropic.thinking` literal each call site needs, so
`spawnforgeAgent.ts` / `aiSdkAdapter.ts` stop duplicating the `adaptive` /
`budget` / `none` switch themselves.

**Deep-tier generations were never affected by the 400** — they pass
`thinking: false`. The exposure was the Pro/creator extended-thinking toggle on
the direct Anthropic backend (the primary route when no gateway key is set, and
the circuit-breaker failover target otherwise).

### Still open

The GATEWAY path emits no Anthropic `providerOptions` at all, so the
extended-thinking toggle remains a silent no-op there — the same state as
before this migration, deliberately not changed in it. Wiring it needs a
decision about whether the AI Gateway forwards `providerOptions.anthropic`
through to the upstream provider, which is not answerable from this repo.

## Addendum: GDD generation is retired (#10181)

`gddGenerator.ts` and its panel are gone, and with them the `gdd` surface. Two
deep-generation surfaces are left: the world builder and cutscenes.

What replaces it is the game brief. `/api/game/decompose` writes it, on
`AI_MODEL_PRIMARY` (`decomposerLlm.ts`), whatever this flag says. That was so
before, for a game asked for in the chat. Moving it to the deep tier would
change the model cost of a call priced at `chat_long`, so it is a decision of
its own and not part of this change.
