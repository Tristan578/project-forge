/**
 * Winnability validator.
 *
 * Checks whether a game can be won: that a player can drive at least one win
 * condition to completion. The answer is advice. It never blocks Play (#10668). A scene with no
 * win condition (the most common failure) can never be won, and a malformed
 * win condition — a goal that points at a deleted entity, a "collect all" with
 * nothing to collect — is just as dead.
 *
 * The check is intentionally STRUCTURAL, not spatial. We verify the pieces a
 * win requires exist and are wired together; we do not run pathfinding to prove
 * the goal is physically reachable (that would be fragile and non-deterministic
 * across generated geometry). "Reachable" here means "there is a player and a
 * goal entity for it to reach", which is what catches the real-world breakages.
 *
 * Mirrors the engine's win semantics in `engine/src/core/game_components.rs`:
 *   - reachGoal:  a CharacterController touches the goal target entity
 *   - collectAll: every Collectible has been picked up by the player
 *   - score:      the player's score reaches a positive target
 *
 * Engine-parity note (reachGoal): a reach-goal scene is structurally winnable
 * when a player and a live goal entity both exist. The win is *delivered* either
 * natively by `system_win_condition` (see #8764/#8771, which must land before this
 * gate's reachGoal pass is satisfied natively) or via the collision-script API
 * (`forge.physics.onCollisionEnter` -> `forge.game.win()`), which already works
 * today. We deliberately do NOT mark such scenes unwinnable: that would be a false
 * alarm about legitimate scripted games. The structural check is the stable
 * contract regardless of which delivery path fires.
 */

import type { SceneGraph, GameComponentData, WinConditionData, CompletionMode } from '@/stores/slices/types';
// Fail-closed: absent or unrecognised modes are `win`. Shared with the plan
// builder's default-goal guarantee so the two cannot disagree (#9998). The
// mode is never inferred from entity names (issue #9901).
import { requiresWinCondition } from '@/lib/playMode/completionMode';

/**
 * Neutralize a scene-supplied identifier before interpolating it into a message
 * that is fed back to the AI as a tool result. Entity ids/names are user- and
 * AI-influenced, so a crafted value could otherwise smuggle instructions into the
 * model's context. Strip everything outside a safe charset and cap the length.
 */
function safeLabel(value: string): string {
  const cleaned = value.replace(/[^\w.\- ]+/g, '').trim().slice(0, 64);
  return cleaned.length > 0 ? cleaned : 'unknown';
}

export type WinnabilityIssueCode =
  | 'NO_WIN_CONDITION'
  | 'GOAL_TARGET_MISSING'
  | 'NO_PLAYER'
  | 'NO_COLLECTIBLES'
  | 'INVALID_TARGET_SCORE'
  | 'UNKNOWN_WIN_CONDITION';

export interface WinnabilityIssue {
  code: WinnabilityIssueCode;
  /** Human-readable, AI-actionable explanation of what to fix. */
  message: string;
  /**
   * The entity carrying the offending win condition, when applicable. This is
   * STRUCTURED METADATA for programmatic use (tests, selecting the entity in the
   * UI) — it is left raw and is the one field NOT run through `safeLabel`. Only
   * `message` is sanitized for display/AI. Never interpolate `entityId` into any
   * AI/LLM-bound text without passing it through `safeLabel` first.
   */
  entityId?: string;
}

export interface WinnabilityReport {
  winnable: boolean;
  /** Empty when winnable; otherwise every reason the game cannot be won. */
  issues: WinnabilityIssue[];
}

interface SceneFacts {
  sceneGraph: SceneGraph;
  hasPlayer: boolean;
  collectibleCount: number;
}

/**
 * Evaluate a single win condition against the scene. Returns the issues that
 * make it unsatisfiable, or an empty array when the condition can be won.
 */
function evaluateCondition(
  entityId: string,
  data: WinConditionData,
  facts: SceneFacts,
): WinnabilityIssue[] {
  switch (data.conditionType) {
    case 'reachGoal': {
      const issues: WinnabilityIssue[] = [];
      const target = data.targetEntityId;
      // `Object.hasOwn`, never a bare index: `targetEntityId` is LLM-authored
      // and also arrives from saved `.forge` scenes, so a value like
      // "constructor" or "toString" resolves off `Object.prototype`, reads as
      // truthy, and declares a scene winnable whose goal entity does not exist
      // — and nobody is told that the game cannot be won.
      if (!target || !Object.hasOwn(facts.sceneGraph.nodes, target)) {
        issues.push({
          code: 'GOAL_TARGET_MISSING',
          entityId,
          message: target
            ? `The "reach goal" win condition points at a goal entity ("${safeLabel(target)}") that no longer exists. Set its target to an entity the player can reach.`
            : 'The "reach goal" win condition has no goal entity set. Choose the entity the player must reach to win.',
        });
      }
      if (!facts.hasPlayer) {
        issues.push({
          code: 'NO_PLAYER',
          entityId,
          message: 'The "reach goal" win condition needs a player to reach it. Add a Character Controller component to the player entity.',
        });
      }
      return issues;
    }
    case 'collectAll': {
      const issues: WinnabilityIssue[] = [];
      if (facts.collectibleCount === 0) {
        issues.push({
          code: 'NO_COLLECTIBLES',
          entityId,
          message: 'The "collect all" win condition has no collectibles to gather, so it can never complete. Add at least one Collectible component to an entity.',
        });
      }
      if (!facts.hasPlayer) {
        issues.push({
          code: 'NO_PLAYER',
          entityId,
          message: 'The "collect all" win condition needs a player to pick the collectibles up. Add a Character Controller component to the player entity.',
        });
      }
      return issues;
    }
    case 'score': {
      // `<= 0` alone would let NaN/Infinity slip through (NaN comparisons are
      // always false), so gate on Number.isFinite first — see CLAUDE.md.
      if (data.targetScore == null || !Number.isFinite(data.targetScore) || data.targetScore <= 0) {
        const shown = Number.isFinite(data.targetScore) ? data.targetScore : 'unset';
        return [{
          code: 'INVALID_TARGET_SCORE',
          entityId,
          message: `The "reach score" win condition needs a positive target score (currently ${shown}). Set a target score greater than zero.`,
        }];
      }
      return [];
    }
    default: {
      // Fail CLOSED. `conditionType` is typed as a union, but the value is
      // LLM-authored and also arrives from `.forge` scenes saved by older
      // builds, so the runtime value is not guaranteed to be a member. The
      // engine collapses anything it cannot parse to `Score` with a target it
      // never accrues (`game_components.rs` `_ => WinConditionType::Score`),
      // which is unwinnable — so returning no issues here would leave
      // the creator without the note that says so (PF-1123 / #8542).
      const shown = typeof data.conditionType === 'string' && data.conditionType
        ? safeLabel(data.conditionType)
        : 'unset';
      return [{
        code: 'UNKNOWN_WIN_CONDITION',
        entityId,
        message: `The win condition type ("${shown}") is not one the engine can run, so the game can never be won. Set it to "reach goal", "collect all", or "reach score".`,
      }];
    }
  }
}

/**
 * Validate whether the given scene can be won. A scene is winnable when at
 * least one of its win conditions is satisfiable; the report lists every reason
 * the others (or all) fail so the message back to the user is specific.
 *
 * `completionMode` (issue #9901) makes the "no win condition" requirement
 * intentional rather than universal: a `sandbox`/`endless`/`narrative` scene
 * with no win condition is winnable (it was never trying to be won), while a
 * `win`-mode scene — and every legacy scene, where the argument is omitted and
 * defaults to `win` — still fails with `NO_WIN_CONDITION`. A win condition that
 * IS present is validated in EVERY mode: a malformed goal never passes just
 * because the mode does not require a win.
 */
export function validateWinnability(
  sceneGraph: SceneGraph,
  allGameComponents: Record<string, GameComponentData[]>,
  completionMode: CompletionMode = 'win',
): WinnabilityReport {
  const graph: SceneGraph = sceneGraph ?? { nodes: {}, rootIds: [] };
  const winConditions: Array<{ entityId: string; data: WinConditionData }> = [];
  let hasPlayer = false;
  let collectibleCount = 0;

  for (const [entityId, components] of Object.entries(allGameComponents ?? {})) {
    for (const component of components ?? []) {
      if (component.type === 'winCondition') {
        winConditions.push({ entityId, data: component.winCondition });
      } else if (component.type === 'characterController') {
        hasPlayer = true;
      } else if (component.type === 'collectible') {
        collectibleCount += 1;
      }
    }
  }

  if (winConditions.length === 0) {
    // A sandbox/endless/narrative game is COMPLETE without a win condition —
    // the creator chose that. Only win-mode (and legacy, defaulted) scenes
    // need one.
    if (!requiresWinCondition(completionMode)) {
      return { winnable: true, issues: [] };
    }
    return {
      winnable: false,
      issues: [{
        code: 'NO_WIN_CONDITION',
        // The last sentence (#9998): the assistant's tool results
        // carry this text, and it is where a creator of a goal-free game first
        // learns the requirement is a choice, not a rule.
        message: 'This scene has no win condition, so the game can never be won. Add a Win Condition component — for example "reach goal" tied to a goal entity, or "collect all" with collectible items. If the game is not meant to be won, set its completion mode to endless, sandbox or narrative instead.',
      }],
    };
  }

  const facts: SceneFacts = { sceneGraph: graph, hasPlayer, collectibleCount };
  const issues: WinnabilityIssue[] = [];
  let anySatisfiable = false;

  for (const { entityId, data } of winConditions) {
    const conditionIssues = evaluateCondition(entityId, data, facts);
    if (conditionIssues.length === 0) {
      anySatisfiable = true;
    } else {
      issues.push(...conditionIssues);
    }
  }

  if (anySatisfiable) {
    return { winnable: true, issues: [] };
  }
  return { winnable: false, issues };
}

/** The first reason of a report in words for someone who does not program. It continues a sentence. */
export function plainReason({ issues }: WinnabilityReport): string {
  switch (issues[0]?.code) {
    case 'NO_PLAYER': return 'there is no player';
    case 'GOAL_TARGET_MISSING': return 'the object to reach is not in the scene';
    case 'NO_COLLECTIBLES': return 'there is nothing to collect';
    case 'INVALID_TARGET_SCORE': return 'the score to reach is not set';
    case 'UNKNOWN_WIN_CONDITION': return 'the goal is of a kind that does not work';
    default: return 'there is no goal';
  }
}

/**
 * Render a winnability report into an actionable chat message. Returns an empty
 * string when the scene is winnable (nothing to surface).
 */
export function formatWinnabilityMessage(report: WinnabilityReport): string {
  if (report.winnable) return '';
  const bullets = report.issues.map(issue => `• ${issue.message}`);
  return [
    "This game can't be won yet:",
    ...bullets,
    'It can still be played. To make it winnable, add or repair a win condition. If it needs no goal, set its completion mode to sandbox.',
  ].join('\n');
}
