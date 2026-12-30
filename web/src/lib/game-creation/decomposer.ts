/**
 * Phase 2A — Game Creation Orchestrator: Decomposer Layer.
 *
 * Converts a natural language game description into an OrchestratorGDD via a
 * STRUCTURED-OUTPUT model call + Zod validation. Retries up to MAX_RETRIES
 * times when the model call fails or the result misses a cross-field
 * invariant. Sanitizes all string fields to prevent second-stage prompt
 * injection.
 *
 * The model returns a typed object (`Output.object`, see `decomposerLlm.ts`),
 * not prose — there is no markdown-fence stripping and no `JSON.parse` here
 * any more (PF-1216 / #9339).
 *
 * The schema the model is asked for, and the cross-field invariants its
 * object is checked against, live in `briefSchema.ts` (#10174): the SAME
 * shape and the SAME checks the manual brief editor validates with, so a
 * brief valid in one path is valid in the other.
 *
 * Spec: specs/2026-03-25-game-creation-orchestrator-phase2a-v4.md (lines 322–578)
 */

import { generateDecomposition } from './decomposerLlm';
import { sanitizePrompt } from '@/lib/ai/contentSafety';
import type { OrchestratorGDD, SystemCategory } from './types';
// The closed per-entity behaviour vocabulary (PF-1114). The prompt below
// enumerates it from the SAME constant the schema validates against, so the
// model is never offered a verb the planner cannot build.
import { BEHAVIOR_VOCAB, behaviorPromptLines } from './behaviorVocabulary';
// Server-safe home of the completion-mode vocabulary (`stores/` is client-only).
import { COMPLETION_MODES, COMPLETION_MODE_INFO } from '@/lib/playMode/completionMode';
// The provider-facing shape and the refined output schema (#10174). The
// provider is handed `zBriefContent` because the cross-field refinement in
// `zBriefOutput` is not expressible in JSON Schema — the provider would
// silently drop it. The split is deliberate: the provider enforces the
// shape, the re-validation below enforces the invariants.
import { BRIEF_LIMITS, briefCodeOf, validateBrief, zBriefContent, zBriefOutput } from './briefSchema';
import type { BriefOutput, OpenDecision } from './briefSchema';

// ---------------------------------------------------------------------------
// Prompt vocabulary
// ---------------------------------------------------------------------------

const SYSTEM_CATEGORIES: SystemCategory[] = [
  'movement', 'input', 'camera', 'world', 'challenge',
  'entities', 'progression', 'feedback', 'narrative',
  'audio', 'visual', 'physics',
];

export type DecompositionOutput = BriefOutput;

// ---------------------------------------------------------------------------
// LLM prompt template
// ---------------------------------------------------------------------------

const DECOMPOSITION_SYSTEM_PROMPT = `You are a game systems architect for SpawnForge, a browser-based game engine.

Given a game description, decompose it into composable SYSTEMS -- not genres. Every game is a combination of independent functional systems.

## Available System Categories
${SYSTEM_CATEGORIES.map(c => `- "${c}"`).join('\n')}

## Rules
1. NEVER use genre labels. Decompose into functional systems only.
2. Every game MUST have at least: one movement OR input system, one camera system, and one world system.
3. Set system priorities: "core" for essential gameplay, "secondary" for important polish, "polish" for nice-to-have.
4. Set dependsOn correctly: movement depends on physics, camera depends on entities, feedback depends on challenge, etc.
5. The feelDirective captures the EMOTIONAL EXPERIENCE, not just function. A "cozy farming sim" and a "hardcore farming sim" have similar systems but different feel.
6. Asset fallbacks must use format "primitive:<name>" or "builtin:<name>" (e.g., "primitive:cube", "builtin:footstep").
6b. Entity "appearance" must use the same format: "primitive:<shape>" where shape is one of cube, sphere, plane, cylinder, cone, torus, capsule. That shape is what gets spawned, so pick the one closest to the entity (a boulder is primitive:sphere, a crate is primitive:cube, a humanoid is primitive:capsule).
7. Limit assetManifest to items the game genuinely needs. Fewer high-impact assets over many decorative ones.
8. estimatedScope: "small" = 1-3 scenes, few entities; "medium" = 3-8 scenes, moderate entities; "large" = 8+ scenes, many entities.
9. If you include a "movement" system, at least one entity in one scene MUST have role "player" -- a movement system with nothing to move is rejected.
10. Entity "behavior" is OPTIONAL, and when present must be EXACTLY one of ${BEHAVIOR_VOCAB.map(b => `"${b}"`).join(', ')}. Any other value is rejected and the whole design is asked for again. What each one does:
${behaviorPromptLines().join('\n')}
10b. Set "behavior" on the things that act -- the enemy that hunts, the guard that walks a route, the creature that runs away, the turret that shoots. Leave it off scenery, lights, cameras and pickups: an object with no "behavior" simply stays where it is placed. Use "idle" only to say that an entity is deliberately still.
11. "completionMode" is OPTIONAL and says how the game is complete. When present it must be EXACTLY one of ${COMPLETION_MODES.map(m => `"${m}"`).join(', ')}:
${COMPLETION_MODES.map(m => `   - "${m}": ${COMPLETION_MODE_INFO[m].description}`).join('\n')}
11b. Set it only when the description says so -- a sandbox or toy, an endless or survival game, a story to explore. Omit it for a game with a goal to reach; an omitted completionMode means "win". Never pick a mode from entity names.
12. "openDecisions" is OPTIONAL, at most ${BRIEF_LIMITS.askedDecisions}. When the description leaves open something that changes the game and that only its author can decide, still fill the field with your best guess, AND add an entry: "path" is that field, which must hold text, in dotted form (such as "completionMode", "feelDirective.pacing" or "systems.0.type"); "question" asks the author in one plain sentence; "options" are 2 to 4 values that the field can hold, your guess first. A description of a few words leaves something open. Never ask about what the description says, and never offer a genre label.
13. A bigger design is refused as a whole: at most ${BRIEF_LIMITS.systems} systems, ${BRIEF_LIMITS.dependsOn} "dependsOn" per system, ${BRIEF_LIMITS.scenes} scenes, ${BRIEF_LIMITS.entitiesPerScene} entities and ${BRIEF_LIMITS.transitionsPerScene} transitions per scene, ${BRIEF_LIMITS.assets} assets and ${BRIEF_LIMITS.constraints} constraints.

## Output Format
Respond with ONLY valid JSON matching this exact structure (no markdown, no explanation):
{
  "title": "string",
  "systems": [{ "category": "movement", "type": "walk+jump", "config": { "gravity": 20 }, "priority": "core", "dependsOn": ["physics"] }],
  "scenes": [{ "name": "string", "purpose": "string", "systems": ["movement"], "entities": [{ "name": "string", "role": "player|enemy|npc|decoration|trigger|interactable|projectile", "systems": ["movement"], "appearance": "primitive:capsule", "behavior": "chase" }], "transitions": [{ "to": "scene name", "trigger": "description" }] }],
  "assetManifest": [{ "type": "3d-model|texture|sound|music|voice|sprite", "description": "string", "entityRef": "optional entity name", "styleDirective": "string", "priority": "required|nice-to-have", "fallback": "primitive:cube" }],
  "estimatedScope": "small|medium|large",
  "styleDirective": "string",
  "feelDirective": { "mood": "string", "pacing": "slow|medium|fast", "weight": "floaty|light|medium|heavy|weighty", "referenceGames": ["string"], "oneLiner": "string" },
  "constraints": ["string"],
  "completionMode": "${COMPLETION_MODES.join('|')} (optional)",
  "openDecisions": [{ "path": "feelDirective.pacing", "question": "string", "options": ["slow", "fast"] }]
}`;

// ---------------------------------------------------------------------------
// Decomposition function
// ---------------------------------------------------------------------------

const MAX_RETRIES = 2;

/**
 * The prompt failed OUR safety filter (`sanitizePrompt`).
 *
 * A distinct type, not a string prefix, because `/api/game/decompose` returns
 * this reason to the user verbatim and every other caught error must NOT be
 * returned (#9736). `spawnforge/no-raw-response-in-catch` exempts a response
 * only where the code narrows with `instanceof` to a class on its
 * `clientSafeErrors` list (set in `web/eslint.config.mjs`), and even then only
 * for the error's own message-shaped properties - so the exemption is visible
 * in the type rather than resting on a message matching a prefix that any
 * upstream error could also produce.
 */
export class PromptRejectedError extends Error {
  constructor(public readonly reason: string) {
    super(`Prompt rejected: ${reason}`);
    this.name = 'PromptRejectedError';
  }
}

/**
 * Decompose a natural language game description into a structured OrchestratorGDD.
 *
 * Calls the LLM with a systems-not-genres prompt, validates JSON output against
 * Zod schemas, sanitizes all string fields to block second-stage prompt injection,
 * and retries up to MAX_RETRIES times on parse/schema failures.
 *
 * @throws {Error} If the prompt is unsafe, or if all retries are exhausted.
 */
export async function decomposeIntoSystems(
  prompt: string,
  projectType: '2d' | '3d',
): Promise<OrchestratorGDD> {
  // [S3] Sanitize the user prompt before LLM call
  const sanitized = sanitizePrompt(prompt, 1000);
  if (!sanitized.safe) {
    // The constructor already prefixes "Prompt rejected: ", so a fallback of
    // 'Prompt rejected' composed into "Prompt rejected: Prompt rejected" — a
    // string /api/game/decompose returns verbatim and orchestratorSlice shows
    // to the user. The fallback has to be a REASON, not a repeat of the prefix.
    throw new PromptRejectedError(sanitized.reason ?? 'content flagged by the safety filter');
  }
  const cleanPrompt = sanitized.filtered!;

  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const userMessage = [
      `Game description: ${cleanPrompt}`,
      `Project type: ${projectType}`,
      attempt > 0
        ? '(Previous attempt had invalid output. Please follow the JSON schema exactly.)'
        : '',
    ].filter(Boolean).join('\n');

    // The provider validates the object against `zBriefContent` before
    // returning it, so a shape failure surfaces here as a throw rather than as
    // unparseable text. Same retry, one fewer way to lose an attempt.
    let parsed: unknown;
    try {
      parsed = await generateDecomposition(
        userMessage,
        DECOMPOSITION_SYSTEM_PROMPT,
        zBriefContent,
      );
    } catch (err) {
      lastError = new Error(
        `Attempt ${attempt + 1}: LLM call failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      continue;
    }

    // Re-validate locally. The provider enforced the SHAPE; this run adds the
    // BUILD-BLOCKING cross-field invariants that JSON Schema cannot express
    // (a movement system needs a player entity, scene names are unique, the
    // dependsOn graph is acyclic — `BUILD_BLOCKING_BRIEF_ISSUE_CODES`), shared
    // with `validateBrief` through `zBriefOutput`, and re-narrows an `unknown`
    // the seam's mock could otherwise smuggle a wrong type through in tests.
    // Each failure is named by the same code `validateBrief` reports. The
    // advisory rules (a dangling transition, an entityRef naming no entity, a
    // progression system in a goal-free mode) are the editor's, not a retry:
    // the plan builder copes with each, and the model is never told about
    // them, so the generic hint below could not help it fix one.
    const result = zBriefOutput.safeParse(parsed);
    if (!result.success) {
      const issues = result.error.issues
        .map(i => {
          const code = briefCodeOf(i);
          return `${i.path.join('.')}: ${i.message}${code ? ` [${code}]` : ''}`;
        })
        .join('; ');
      lastError = new Error(
        `Attempt ${attempt + 1}: Schema validation failed: ${issues}`,
      );
      continue;
    }

    const data = result.data;

    // [S3] Sanitize all GDD string fields before they become second-stage LLM inputs
    const sanitizedTitle = sanitizePrompt(data.title, 200);
    const sanitizedStyle = sanitizePrompt(data.styleDirective, 500);
    const sanitizedOneLiner = sanitizePrompt(data.feelDirective.oneLiner, 200);

    // [FIX: NS2] Sanitize mood and each referenceGames entry.
    // These are LLM-generated strings that flow into second-stage prompts
    // (e.g. physics_profile, audio, visual executors receive feelDirective).
    // Without sanitization, a malicious LLM response could inject prompts
    // via mood or referenceGames fields.
    const sanitizedMood = sanitizePrompt(data.feelDirective.mood, 100);

    // [FIX: V4-5] Unsafe referenceGames entries are dropped entirely (same
    // pattern as constraints). Falling back to raw .slice() would pass
    // unsanitized LLM output into second-stage prompts.
    const sanitizedRefGames: string[] = [];
    for (const game of data.feelDirective.referenceGames) {
      const gameResult = sanitizePrompt(game, 100);
      // [FIX: NS2] Check .safe before using .filtered
      if (gameResult.safe) {
        sanitizedRefGames.push(gameResult.filtered ?? game.slice(0, 100));
      }
      // Unsafe entries are dropped — not truncated to raw substring
    }

    // [FIX: NB3] Sanitize constraints: check .safe BEFORE using .filtered.
    // If sanitization marks a constraint as unsafe (entirely composed of
    // injection patterns), reject it rather than silently passing through.
    const sanitizedConstraints: string[] = [];
    for (const c of data.constraints) {
      const cResult = sanitizePrompt(c, 200);
      if (cResult.safe) {
        sanitizedConstraints.push(cResult.filtered ?? c.slice(0, 200));
      }
      // [FIX: NB3] Unsafe constraints are dropped entirely — they were
      // composed entirely of injection content. We do NOT fall back to
      // the raw string because that would pass unsanitized text to
      // downstream LLM prompts.
    }

    // An answer goes into the design, and from there into later prompts. A question
    // with an unsafe part, or about no place in the design, is dropped as a whole.
    const openDecisions: OpenDecision[] = [];
    for (const { path, question, options } of data.openDecisions ?? []) {
      const [asked, ...answers] = [question, ...options].map((text) => sanitizePrompt(text, BRIEF_LIMITS.decisionText));
      if (!/^\w+(\.\w+)*$/.test(path) || !asked.safe || !answers.every(({ safe }) => safe)) continue;
      openDecisions.push({ id: crypto.randomUUID(), path, question: asked.filtered!, options: answers.map(({ filtered }) => filtered!) });
    }

    const design: OrchestratorGDD = {
      id: crypto.randomUUID(),
      // [FIX: Sentry] Never fall back to raw unsanitized LLM output.
      // If title is unsafe (injection content), use a generic fallback.
      title: sanitizedTitle.safe
        ? sanitizedTitle.filtered!
        : 'Untitled Game',
      description: cleanPrompt,
      systems: data.systems,
      // Sanitize nested string fields in scenes (entity names, purposes, appearance).
      // These flow into executor inputs and downstream LLM prompts.
      scenes: data.scenes.map(scene => {
        const sName = sanitizePrompt(scene.name, 200);
        const sPurpose = sanitizePrompt(scene.purpose, 500);
        return {
          ...scene,
          name: sName.safe ? sName.filtered! : 'Scene',
          purpose: sPurpose.safe ? sPurpose.filtered! : '',
          transitions: scene.transitions.map(t => {
            const tTo = sanitizePrompt(t.to, 100);
            const tTrigger = sanitizePrompt(t.trigger, 200);
            return {
              to: tTo.safe ? tTo.filtered! : '',
              // Not empty: a brief needs a word here, and would be refused as a whole (#10180).
              trigger: tTrigger.safe ? tTrigger.filtered! : 'reach the exit',
            };
          }).filter(t => t.to.length > 0),
          entities: scene.entities.map(entity => {
            const eName = sanitizePrompt(entity.name, 200);
            const eAppearance = sanitizePrompt(entity.appearance, 300);
            return {
              ...entity,
              name: eName.safe ? eName.filtered! : 'Entity',
              appearance: eAppearance.safe ? eAppearance.filtered! : 'default appearance',
            };
          }),
        };
      }),
      assetManifest: data.assetManifest.map(a => {
        // [S4] Sanitize styleDirective on each asset
        const assetStyle = sanitizePrompt(a.styleDirective, 300);
        return {
          ...a,
          // If unsafe, fall back to generic description — never pass raw unsanitized
          // LLM output to downstream asset generation prompts
          styleDirective: assetStyle.safe
            ? assetStyle.filtered!
            : 'default style',
        };
      }),
      estimatedScope: data.estimatedScope,
      // [FIX: Sentry] Never fall back to raw unsanitized LLM output.
      styleDirective: sanitizedStyle.safe
        ? sanitizedStyle.filtered!
        : 'default style',
      feelDirective: {
        ...data.feelDirective,
        // [FIX: NS2] mood sanitized
        // [FIX: V4-5] Unsafe mood falls back to 'neutral', not raw string.
        // A mood string that is entirely injection content must not be passed
        // to second-stage prompts (physics_profile, audio, visual executors).
        mood: sanitizedMood.safe
          ? sanitizedMood.filtered!
          : 'neutral',
        // [FIX: NS2] referenceGames entries sanitized
        referenceGames: sanitizedRefGames,
        // [FIX: Sentry] Never fall back to raw unsanitized LLM output.
        oneLiner: sanitizedOneLiner.safe
          ? sanitizedOneLiner.filtered!
          : 'A new game experience',
      },
      constraints: sanitizedConstraints, // [FIX: NB3] unsafe constraints dropped
      projectType,
      // An enum value, so nothing to sanitize. Spread in only when stated: an
      // absent key is the legacy `win` brief, and a key present with
      // `undefined` would read as a stated mode to anything checking `in`.
      ...(data.completionMode !== undefined ? { completionMode: data.completionMode } : {}),
      ...(openDecisions.length > 0 ? { openDecisions } : {}),
    };
    // The editor keeps it as a brief, which has limits that the provider's shape does not. One
    // that it would refuse is asked for again, or refunded, and never paid for and thrown away.
    const { brief, issues } = validateBrief(design);
    if (brief) return design;
    lastError = new Error(`Attempt ${attempt + 1}: Not a brief: ${issues.map(({ path, message, code }) => `${path.join('.')}: ${message} [${code}]`).join('; ')}`);
  }

  throw lastError ?? new Error('decomposeIntoSystems failed after all retries');
}
