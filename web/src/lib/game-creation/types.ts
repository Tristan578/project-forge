/**
 * Phase 2A — Game Creation Orchestrator type definitions.
 *
 * Systems-not-genres: games are compositions of independent systems
 * (movement, input, camera, etc.), not genre categories.
 *
 * Approved spec: specs/2026-03-25-game-creation-orchestrator-phase2a-v4.md
 * Review: 4/4 PASS (architect, security, UX, DX)
 */

import { z } from 'zod';
import type { GddScope } from '@/lib/config/enums';
import type { EditorState } from '@/stores/editorStore';
import type { CompletionMode } from '@/stores/slices/types';
import type { Behavior } from './behaviorVocabulary';

// ---------------------------------------------------------------------------
// Executor names (type-safe union — compile-time checked)
// ---------------------------------------------------------------------------

export type ExecutorName =
  | 'plan_present'
  | 'scene_create'
  | 'physics_enable'
  | 'physics_profile'
  | 'camera_setup'
  | 'character_setup'
  | 'game_component'
  // A parameterized behaviour template bound to an entity (PF-1114). Distinct
  // from `custom_script_generate`: it makes no model call and costs no tokens,
  // and its source is hand-written and pinned against `forgeTypes.ts`.
  | 'behavior_script'
  | 'entity_setup'
  | 'world_build'
  | 'asset_generate'
  | 'custom_script_generate'
  | 'verify_all_scenes'
  | 'auto_polish';

// ---------------------------------------------------------------------------
// System categories
// ---------------------------------------------------------------------------

export type SystemCategory =
  | 'movement' | 'input' | 'camera' | 'world' | 'challenge'
  | 'entities' | 'progression' | 'feedback' | 'narrative'
  | 'audio' | 'visual' | 'physics';

const SYSTEM_CATEGORIES_ARRAY: [SystemCategory, ...SystemCategory[]] = [
  'movement', 'input', 'camera', 'world', 'challenge',
  'entities', 'progression', 'feedback', 'narrative',
  'audio', 'visual', 'physics',
];

export const zSystemCategory = z.enum(SYSTEM_CATEGORIES_ARRAY);

// ---------------------------------------------------------------------------
// Game System
// ---------------------------------------------------------------------------

export interface GameSystem {
  category: SystemCategory;
  type: string;
  config: Record<string, unknown>;
  priority: 'core' | 'secondary' | 'polish';
  dependsOn: SystemCategory[];
}

// ---------------------------------------------------------------------------
// Feel Directive — captures experiential intent beyond raw systems
// ---------------------------------------------------------------------------

export interface FeelDirective {
  mood: string;
  pacing: 'slow' | 'medium' | 'fast';
  weight: 'floaty' | 'light' | 'medium' | 'heavy' | 'weighty';
  referenceGames: string[];
  oneLiner: string;
}

// ---------------------------------------------------------------------------
// Scene and Entity Blueprints
// ---------------------------------------------------------------------------

export interface SceneBlueprint {
  name: string;
  purpose: string;
  systems: SystemCategory[];
  entities: EntityBlueprint[];
  transitions: { to: string; trigger: string }[];
}

/**
 * Every role the GDD generator may file an entity under.
 *
 * ONE exported copy, because three consumers have to agree on it and a
 * hand-mirrored second copy is how they stop agreeing: the Zod schema the LLM
 * output is validated against (`zEntityRole`, used by `decomposer.ts`), the
 * `EntityBlueprint` type below, and `physicsRoles.ts`, which decides which of
 * these roles gets a physical body.
 *
 * Drift there is silent AND load-bearing: a role this list gains but
 * `PHYSICS_ROLE_PROFILES` does not is dropped from the `physics_enable` step by
 * a bare `continue`, so entities with that role spawn with no `PhysicsEnabled`
 * and no collider — nothing in the generated game collides with them, which is
 * exactly the bug PF-1213 exists to fix. Deriving `PhysicsRole` from this tuple
 * makes that a compile error instead.
 *
 * Same single-source-of-truth shape as `SYSTEM_CATEGORIES_ARRAY` above.
 */
export const ENTITY_ROLES = [
  'player', 'enemy', 'npc', 'decoration', 'trigger', 'interactable', 'projectile',
] as const;

export type EntityRole = (typeof ENTITY_ROLES)[number];

export const zEntityRole = z.enum(ENTITY_ROLES);

export interface EntityBlueprint {
  name: string;
  role: EntityRole;
  systems: SystemCategory[];
  /** Free text; `primitive:<shape>` selects the spawned mesh (see entitySetupExecutor). */
  appearance: string;
  /**
   * What this entity DOES, from the closed vocabulary in `behaviorVocabulary.ts`
   * (PF-1114). Optional: most entities are scenery, and every GDD written before
   * the field existed stays valid.
   *
   * SINGULAR on purpose. The plural `behaviors` was a free-text array the model
   * filled with prose no executor read (PF-1111); `decomposer.test.ts` asserts
   * the decomposition prompt never contains that word, so the plural cannot come
   * back without a deliberate test change.
   */
  behavior?: Behavior | undefined;
}

// ---------------------------------------------------------------------------
// Asset Manifest
// ---------------------------------------------------------------------------

export interface AssetNeed {
  type: '3d-model' | 'texture' | 'sound' | 'music' | 'voice' | 'sprite';
  description: string;
  entityRef?: string | undefined;
  styleDirective: string;
  priority: 'required' | 'nice-to-have';
  fallback: string;
}

export const FALLBACK_SCHEMA = z.string().regex(
  /^(primitive|builtin):[a-z][a-z0-9_-]{0,63}$/,
  'Fallback must be "primitive:<name>" or "builtin:<name>" with lowercase alphanumeric name'
);

// ---------------------------------------------------------------------------
// Orchestrator GDD — the systems-based game design document
// ---------------------------------------------------------------------------

export interface OrchestratorGDD {
  id: string;
  title: string;
  description: string;
  systems: GameSystem[];
  scenes: SceneBlueprint[];
  assetManifest: AssetNeed[];
  estimatedScope: GddScope;
  styleDirective: string;
  feelDirective: FeelDirective;
  constraints: string[];
  projectType: '2d' | '3d';
  /**
   * The game's intentional completion semantics (#9901). Optional on the brief:
   * absent means the classic `win` default, preserving every GDD authored before
   * the field existed.
   *
   * Set by the decomposer when the model states it (`zBriefContent` in
   * `briefSchema.ts` validates it against `COMPLETION_MODES`, the same list the
   * manual picker and the `set_completion_mode` tool use). Propagated by
   * `scene_create`, which reads it through `ExecutorContext.gdd` and stages it
   * on `newScene`, so it lands on `SceneGraph.completionMode` as native
   * editable data (#9998). It also tells `planBuilder` not to invent a default
   * win condition for an endless/sandbox/narrative brief. Chosen explicitly,
   * never inferred from entity names.
   *
   * `| undefined` is deliberate (`exactOptionalPropertyTypes`): a validated
   * `GameBrief` (#10174) infers the key as `mode | undefined`, and the brief
   * has to be assignable here so the manual path feeds `buildPlan` the same
   * object the AI path does. Readers already treat absence and `undefined`
   * alike (`requiresWinCondition` reads both as `win`).
   */
  completionMode?: CompletionMode | undefined;
}

// ---------------------------------------------------------------------------
// Plan and Steps
// ---------------------------------------------------------------------------

export interface PlanStep {
  id: string;
  executor: ExecutorName;
  input: Record<string, unknown>;
  dependsOn: string[];
  maxRetries: number;
  optional: boolean;
  fallbackStepId?: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
  output?: Record<string, unknown>;
  error?: OrchestratorStepError | undefined;
  userFacingErrorMessage?: string;
}

export interface OrchestratorPlan {
  id: string;
  projectId: string;
  prompt: string;
  gdd: OrchestratorGDD;
  steps: PlanStep[];
  approvalGates: ApprovalGate[];
  tokenEstimate: TokenEstimate;
  status: 'planning' | 'awaiting_approval' | 'executing' | 'completed' | 'failed' | 'cancelled';
  currentStepIndex: number;
  createdAt: number;
  /**
   * Problems with the PLAN itself, as opposed to a step that ran and had
   * something to report (`PlanStep.warnings`).
   *
   * `runPipeline` records an empty `steps` slot here. It tolerates one rather
   * than crashing on it, and a tolerated gap with nothing written down is a
   * plan that reports full success while a step it was supposed to run simply
   * is not there.
   *
   * Read by `orchestratorSlice.runPipelineFromPlan`, which folds these into
   * `orchestratorWarnings` once the run settles so they render in the panel's
   * warning list alongside the per-step notes. Anything written here that no
   * caller picks up is invisible to the user, which is the whole failure this
   * field exists to prevent.
   */
  warnings?: string[];
}

export interface OrchestratorStepError {
  code: string;
  message: string;
  userFacingMessage: string;
  retryable: boolean;
  details?: unknown;
}

// ---------------------------------------------------------------------------
// Approval Gates
// ---------------------------------------------------------------------------

export interface ApprovalGate {
  id: string;
  label: string;
  description: string;
  afterStepId: string;
  status: 'pending' | 'approved' | 'rejected';
  displayData: ApprovalDisplayData;
}

export interface ApprovalDisplayData {
  sceneSummaries?: Array<{
    name: string;
    entityCount: number;
    systemDescriptions: string[];
  }>;
  assetList?: Array<{
    description: string;
    type: string;
    estimatedTokenCost: number;
    hasFallback: boolean;
  }>;
  completionSummary?: {
    totalEntities: number;
    totalScenes: number;
    totalScripts: number;
    warnings: string[];
  };
}

// ---------------------------------------------------------------------------
// Token Estimation
// ---------------------------------------------------------------------------

/** The server settles the generations of a build itself, so the client counts the rest. */
export const ASSET_COST_CATEGORY = 'Asset creation';

export interface TokenEstimate {
  breakdown: Array<{
    category: string;
    estimatedTokens: number;
    variance: number;
  }>;
  totalEstimated: number;
  totalVarianceHigh: number;
  totalVarianceLow: number;
  userTier: string;
  sufficientBalance: boolean;
  warningMessage?: string | undefined;
}

// ---------------------------------------------------------------------------
// Executor Context and Definition
// ---------------------------------------------------------------------------

export type UserTier = 'starter' | 'hobbyist' | 'creator' | 'pro';

export interface ExecutorContext {
  /**
   * Sends ONE command and answers whether the engine took it.
   *
   * The return type used to be `void`, and that was a lie about the wire: the
   * real dispatcher (`useEngineEvents.dispatchCommand`) has always returned a
   * `CommandResponse` carrying `success` and `error`, and the engine's own
   * rejections — an unknown command name, a malformed payload, an oversized
   * batch — arrive through it. Erasing that to `void` here meant every executor
   * calling this directly reported `success` for a command the engine had
   * refused, and `sendCommands` had no choice but to return `true` on its
   * unbatched path (PF-1231).
   *
   * `| void` rather than a plain `CommandResponse`: the store-level
   * `CommandDispatcher` (`stores/editorStore.ts`) permits either, and test
   * doubles overwhelmingly return nothing. A dispatcher that answers nothing is
   * read as "no rejection to report", which is the same verdict the old
   * signature forced — so widening the type cannot make a passing case fail.
   *
   * Prefer `sendCommands()` (executors/engineDispatch.ts) over calling this
   * directly: it batches when the context has a batch dispatcher and collapses
   * either path to a single boolean.
   */
  dispatchCommand: (command: string, payload: unknown) => import('@/hooks/useEngine').CommandResponse | void;
  dispatchCommandBatch?: ((commands: Array<{ command: string; payload?: unknown }>) => import('@/hooks/useEngine').BatchResult) | undefined;
  /**
   * Reads the editor store LIVE at call time.
   *
   * Supplied by the orchestrator rather than imported, deliberately: a static
   * or dynamic `import('@/stores/editorStore')` from an executor is a real
   * module edge, and the executor barrel is reachable from
   * `/api/game/decompose`, so importing the store there drags `useEngine`
   * (and its `useSyncExternalStore`) into a React Server Component and breaks
   * `next build`. Passing a function keeps the edge in client-only code.
   *
   * This replaced a plain `store: EditorState` snapshot field. The snapshot was
   * taken once, before the pipeline started, and Zustand 5 replaces the state
   * object on every write (`state = Object.assign({}, state, next)`) — so it
   * could never observe a write made by an earlier step, and every entity the
   * pipeline itself spawned was missing from it. Two executors were reading it
   * as if it were live; one of them dispatched a despawned `entityId` straight
   * to the engine (PF-1118). The field is gone rather than deprecated so the
   * mistake is a type error, not a comment someone has to notice.
   */
  getStore: () => EditorState;
  projectType: '2d' | '3d';
  userTier: UserTier;
  signal: AbortSignal;
  /**
   * The output of the FIRST COMPLETED step matching a step id or executor name.
   *
   * Same "completed only" rule as `resolveStepOutputs` below, and for the same
   * reason: a caller reaching for one output must not get a different answer
   * about what counts as an output than a caller reaching for all of them. A
   * step that has not run, produced no output, was skipped, or FAILED
   * contributes nothing here either — see the note on `resolveStepOutputs` for
   * why a truthy `output` is not evidence the step worked.
   *
   * Answers with the FIRST match, which is the right answer for a step that
   * appears once and a silently wrong one for a step that does not. Reach for
   * `resolveStepOutputs` whenever the executor can be planned more than once.
   */
  resolveStepOutput: (stepIdOrExecutorName: string) => Record<string, unknown> | undefined;
  /**
   * The output of EVERY completed step run by `executorName`, in plan order.
   *
   * `resolveStepOutput` answers with the FIRST match, which is the right answer
   * for a step that appears once and a silently wrong one for a step that does
   * not. A plan carries two `physics_enable` steps — one for the blueprint cast
   * (planBuilder Phase 2.5) and one for the world geometry (`systems/world.ts`)
   * — so reading the singular resolver for its `entityIds` returns the cast and
   * drops the ground, platforms and walls with nothing to show for it: the feel
   * pass lands on the player and the collectibles but not on the floor they
   * stand on. Nothing errors, because the ids simply never arrive.
   *
   * COMPLETED steps only. A step that has not run, produced no output, was
   * skipped, or FAILED contributes nothing — `pipelineRunner` deliberately keeps
   * a failed step's diagnostic output on the step (`verify_all_scenes` reports
   * why the game cannot be won and then returns `success: false`), so a truthy
   * `output` is not evidence the step worked. A failed OPTIONAL step is skipped
   * and the plan carries on, which is precisely when folding its half-finished
   * ids in as finished work would go unnoticed.
   */
  resolveStepOutputs: (executorName: string) => Record<string, unknown>[];
  /**
   * Reads the engine's REAL current view of one entity, correlated by id
   * (#9899). Backed by `get_entity_details` -> `QUERY_ENTITY_DETAILS`
   * (engine/src/bridge/query.rs), whose response the orchestrator caches. A call
   * fires a fresh query AND returns the most recently observed snapshot, so
   * `observeEngineEffect` polling it eventually reads the state the query
   * produced — or `undefined` while the entity does not (yet) exist.
   *
   * OPTIONAL on purpose. A context without it (every existing unit test, and any
   * WASM build wired before this field existed) keeps the legacy
   * `waitForEngineFrame` path in the spawn/transform executors — confirmation is
   * an upgrade, never a hard dependency that could strand a caller.
   */
  observeEntity?: (entityId: string) => ObservedEntity | undefined;
  /**
   * The brief the plan was built from (#9998). Set by `runPipeline` from
   * `plan.gdd`, so every executor in a run reads the same one; a caller's own
   * value is replaced, exactly as the step resolvers are.
   *
   * Read-only by contract: executors take facts OFF the brief (today,
   * `scene_create` reads `completionMode`); they never edit it. OPTIONAL so a
   * context built outside `runPipeline` (unit tests, older callers) still
   * type-checks — an executor must treat its absence as "the brief said
   * nothing", which for the completion mode is the legacy `win`.
   */
  gdd?: Readonly<OrchestratorGDD>;
  /** The step that is executed. Set by `runPipeline`. */
  stepId?: string;
  /**
   * Makes a sound and puts it on its object (`lib/generate/buildSound.ts`). Supplied by the
   * orchestrator for the reason given at `getStore`, and because it holds the reservation
   * that pays. Without it the sound step reports that generation is unavailable.
   *
   * @throws With a message for the person, when the object does not have the sound. An
   * AbortError when the build was cancelled before the sound was charged.
   */
  generateSound?: (sound: BuildSound) => Promise<{ assetId: string; assetName: string }>;
}

export interface BuildSound {
  /** One step is charged once. */
  stepId: string;
  prompt: string;
  durationSeconds?: number | undefined;
  /** Without one, the sound is only added to the project. */
  entityId?: string | undefined;
}

export interface ExecutorDefinition {
  name: ExecutorName;
  inputSchema: z.ZodType;
  execute: (input: Record<string, unknown>, ctx: ExecutorContext) => Promise<ExecutorResult>;
  userFacingErrorMessage: string;
}

export interface ExecutorResult {
  success: boolean;
  output?: Record<string, unknown>;
  error?: OrchestratorStepError | undefined;
}

// ---------------------------------------------------------------------------
// Confirmed engine effects (#9899, operation family ai.FR-1.OP-01)
// ---------------------------------------------------------------------------

/**
 * A snapshot of the engine's REAL view of one entity, correlated by id.
 *
 * This is what `get_entity_details` -> `QUERY_ENTITY_DETAILS` carries back
 * (engine/src/bridge/query.rs). The engine emits this event ONLY when the
 * entity exists. A `readEntityObservation` miss means no response has been
 * cached yet; it cannot distinguish an absent entity from a delayed response.
 * The cache may also contain an older observation for the same entity.
 */
export interface ObservedEntity {
  entityId: string;
  transform?: {
    /** World-space translation, engine order [x, y, z]. */
    position: [number, number, number];
    /** Euler degrees, matching the `QUERY_ENTITY_DETAILS` payload. */
    rotation: [number, number, number];
    scale: [number, number, number];
  };
}

/**
 * The four terminal verdicts of a confirmed spawn/transform (#9899).
 *
 *  - `applied`    — an engine observation for the target entity satisfies the
 *                   intended effect. The adapter reads the latest cached
 *                   response; it does not receive a command acknowledgement.
 *  - `rejected`   — the dispatcher refused the command outright (`sendCommands`
 *                   returned false). No observation is attempted.
 *  - `timed-out`  — the command was accepted but the observation deadline
 *                   (5 s) expired without the engine ever showing the effect.
 *  - `cancelled`  — the caller aborted while the observation was still open.
 */
export type EngineEffectStatus = 'applied' | 'rejected' | 'timed-out' | 'cancelled';

/**
 * A typed, correlated result for one spawn or transform operation.
 *
 * `operationId` identifies the caller's observation attempt and `entityId`
 * identifies its target. The engine query response carries only the entity id;
 * the operation id on this result does not prove when that response was taken.
 */
export interface EngineEffectResult {
  status: EngineEffectStatus;
  operationId: string;
  entityId: string;
  /** Present only for `applied` — the observed engine state that satisfied it. */
  observed?: ObservedEntity;
}
