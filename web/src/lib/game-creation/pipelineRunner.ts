/**
 * Pipeline Runner — generic step executor for the Game Creation Orchestrator.
 *
 * Executes OrchestratorPlan steps in array order, respecting dependsOn chains,
 * handling retries, abort signals, and approval gates. Mutates the plan in
 * place and returns it.
 *
 * No external imports beyond types, and two dependency-free values:
 * `EngineDispatchThrewError`, so the generic catch can tell an engine throw
 * (never retried) from any other exception without reaching the store or the
 * engine, and `endRunningGame`, which gets the store from the context.
 */

import type {
  OrchestratorPlan,
  PlanStep,
  ExecutorDefinition,
  ExecutorContext,
  ExecutorName,
  ExecutorResult,
  ApprovalGate,
} from './types';
import { EngineDispatchThrewError } from '@/lib/scenes/engineDispatchThrew';
import { endRunningGame } from './executors/shared';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface PipelineCallbacks {
  onStepComplete?: (stepId: string, result: ExecutorResult) => void;
  onGateReached?: (gate: ApprovalGate) => Promise<'approved' | 'rejected'>;
  onPlanStatusChange?: (status: OrchestratorPlan['status']) => void;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Steps that change nothing in the scene, so a game that runs may go on: the plan is shown, and assets cannot be made yet. */
const MAKES_NOTHING: ReadonlySet<ExecutorName> = new Set(['plan_present', 'asset_generate']);

function setPlanStatus(plan: OrchestratorPlan, status: OrchestratorPlan['status'], callbacks?: PipelineCallbacks): void {
  plan.status = status;
  callbacks?.onPlanStatusChange?.(status);
}

function setStepStatus(step: PlanStep, status: PlanStep['status']): void {
  step.status = status;
}

/**
 * Mark the step at `index` skipped, tolerating an empty slot.
 *
 * The "skip everything after the failure" loops walk raw indices, so they are
 * the one place a hole or a `null` in `plan.steps` is guaranteed to be touched
 * — and a bare `step.status =` there turns a handled step failure into an
 * unhandled TypeError, i.e. the failure path is where the crash lands.
 */
function skipStepAt(plan: OrchestratorPlan, index: number): void {
  const step = plan.steps[index];
  if (step) setStepStatus(step, 'skipped');
}

/**
 * The two user-facing notices `recordEmptyStepSlots` can write. Kept as
 * constants (rather than interpolating the empty-slot indices into the
 * displayed text) for two reasons: the text is what a player reads, so it
 * stays in plain language with no zero-based "slot" jargon — the dev-facing
 * detail (which indices, how many) goes to `console.warn` instead — and a
 * fixed, finite set of possible strings is what makes de-duplication on
 * re-run (below) a simple equality filter rather than a parse.
 */
const EMPTY_STEP_WARNING_SINGULAR =
  'One of the planned steps was missing from the plan and was not run — regenerate the plan to fill it in.';
const EMPTY_STEP_WARNING_PLURAL =
  'Some of the planned steps were missing from the plan and were not run — regenerate the plan to fill them in.';

/**
 * The marker every notice `recordSkippedOptionalSteps` writes begins with.
 *
 * An optional step that fails is skipped and the plan carries on — which is the
 * whole point of `optional`, but it also means the game the user gets is
 * quietly missing something they asked for. The step's own `userFacingMessage`
 * already says WHAT was lost; this prefix is what makes the notice
 * recognisable as this function's own on a re-run, so the de-duplication below
 * can be a `startsWith` rather than a parse. It is deliberately not a fixed
 * full string the way the empty-slot notices are: the tail varies per executor.
 */
const SKIPPED_OPTIONAL_WARNING_PREFIX = 'Not everything in the plan could be applied: ';

/**
 * Record every empty slot in `plan.steps` on the plan itself.
 *
 * The runner does not build the plan it is handed: `runPipeline` is exported
 * from the package barrel and takes any `OrchestratorPlan`, and the store hands
 * one straight through from its public `setPlan`. So `plan.steps` is
 * caller-supplied data, not something `buildPlan` vouched for, and the readers
 * below refuse to dereference it blind.
 *
 * Tolerating a gap is only half an answer, though. A plan with a missing step
 * would otherwise run every step that IS there, report `completed`, and leave
 * nothing anywhere to say that a step the plan called for never ran. The slots
 * are recorded rather than compacted away so the indices the rest of the run
 * reports — `currentStepIndex`, the panel's progress — keep meaning what they
 * meant when the plan was handed over.
 *
 * Written on the plan rather than handed to a callback because there is no step
 * to hang it on — the slot is empty. `orchestratorSlice.runPipelineFromPlan`
 * folds `plan.warnings` into `orchestratorWarnings` once the run settles, which
 * is what puts it in front of a user; a write no reader picks up would be the
 * same silence in a different place.
 *
 * This function owns only the two exact notices it writes below — it is NOT
 * the only writer of `plan.warnings`. `planBuilder` writes its own planning
 * warnings onto the same array, which is why the cleanup below filters by
 * exact message match instead of replacing the array: whatever another
 * producer put there must survive this pass untouched.
 * `runPipeline` can run the same plan object more than once (a retry, a
 * re-run after a fix) and a plan handed back through `setPlan` can arrive
 * with its own `warnings` array already carrying a PRIOR run's notice — so a
 * bare `push` would grow the array by one every time `plan.steps` still has
 * the same gap, and the panel would show the same note N times. Strip any
 * notice this function wrote on an earlier call before deciding whether to
 * write a fresh one, rather than blindly appending or replacing the whole
 * array (which would also be safe today, but would silently discard any
 * OTHER producer's warnings the day one exists).
 */
function recordEmptyStepSlots(plan: OrchestratorPlan): void {
  const empty: number[] = [];
  for (let i = 0; i < plan.steps.length; i += 1) {
    if (!plan.steps[i]) empty.push(i);
  }
  const original = plan.warnings;
  const withoutOwnNotice = (original ?? []).filter(
    w => w !== EMPTY_STEP_WARNING_SINGULAR && w !== EMPTY_STEP_WARNING_PLURAL,
  );
  if (empty.length === 0) {
    // Only write back when this function actually had a stale notice of its
    // own to drop — an untouched `undefined` (no warnings ever recorded)
    // must stay `undefined`, not become `[]`.
    if (withoutOwnNotice.length !== (original ?? []).length) {
      plan.warnings = withoutOwnNotice;
    }
    return;
  }
  console.warn(
    `[pipelineRunner] plan step ${empty.length === 1 ? 'slot' : 'slots'} ${empty.join(', ')} `
      + `${empty.length === 1 ? 'is' : 'are'} empty; ${empty.length === 1 ? 'that step' : 'those steps'} did not run.`,
  );
  withoutOwnNotice.push(empty.length === 1 ? EMPTY_STEP_WARNING_SINGULAR : EMPTY_STEP_WARNING_PLURAL);
  plan.warnings = withoutOwnNotice;
}

/**
 * Record every optional step that failed and was skipped, on the plan itself.
 *
 * Without this, `optional: true` is indistinguishable from success at the only
 * place the user looks. A behaviour the design asked for silently does not
 * exist, and the pipeline reports "completed" — the same class of lie as a
 * green check over a broken artifact.
 *
 * Only steps carrying an `error` are reported. An optional step skipped because
 * a DEPENDENCY did not complete gets no error (see `dependenciesMet` above), and
 * reporting it would name a consequence rather than a cause: the step that
 * actually failed is the one that writes a notice.
 *
 * Idempotent for the same reason and in the same shape as
 * `recordEmptyStepSlots`: `runPipeline` can be handed the same plan object
 * twice, so this strips its own prior notices before writing fresh ones and
 * leaves every other producer's warnings untouched.
 */
function recordSkippedOptionalSteps(plan: OrchestratorPlan): void {
  const notices: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < plan.steps.length; i += 1) {
    const step = plan.steps[i];
    if (!step || !step.optional || step.status !== 'skipped' || !step.error) continue;
    const notice =
      SKIPPED_OPTIONAL_WARNING_PREFIX + (step.error.userFacingMessage || step.error.message);
    // Ten enemies that all failed the same way is one thing the user needs to
    // know, not ten lines of the same sentence.
    if (seen.has(notice)) continue;
    seen.add(notice);
    notices.push(notice);
  }

  const original = plan.warnings;
  const withoutOwnNotices = (original ?? []).filter(
    w => !w.startsWith(SKIPPED_OPTIONAL_WARNING_PREFIX),
  );
  if (notices.length === 0) {
    // An untouched `undefined` (nothing was ever recorded) must stay
    // `undefined`, not become `[]`.
    if (withoutOwnNotices.length !== (original ?? []).length) {
      plan.warnings = withoutOwnNotices;
    }
    return;
  }
  plan.warnings = [...withoutOwnNotices, ...notices];
}

/**
 * Check whether all steps listed in dependsOn have completed successfully.
 * Uses a precomputed Map for O(1) lookups instead of O(n) find() per dep.
 */
function dependenciesMet(step: PlanStep, stepMap: Map<string, PlanStep>): boolean {
  for (const depId of step.dependsOn) {
    const dep = stepMap.get(depId);
    if (!dep || dep.status !== 'completed') {
      return false;
    }
  }
  return true;
}

/**
 * Keep a failed step's diagnostic output on the step.
 *
 * A failing executor is not necessarily silent: `verify_all_scenes` reports
 * WHY the game cannot be won on its output (`warnings`, `winnable`,
 * `winnabilityIssues`) and then returns `success: false`, because an unwinnable
 * game must fail the plan rather than be handed over. `step.output` used to be
 * assigned on the success path only, so everything the step had to say was
 * dropped the moment it said it — the live `onStepComplete` callback saw the
 * result, but the plan itself carried an empty step, and the plan is what the
 * orchestrator store re-reads when the run settles and what the panel renders
 * from afterwards.
 *
 * NOT for downstream steps: `resolveStepOutput` and `resolveStepOutputs` both
 * filter on `status === 'completed'`, so a failed step's diagnostics can never
 * be mistaken for a result an executor can build on. Retaining it is for the
 * humans reading the finished run.
 *
 * Only assigned when the executor really produced output: a genuinely empty
 * failure must stay `undefined` rather than become `{}`, which a dependent
 * would read as "ran, produced nothing".
 */
function retainDiagnosticOutput(step: PlanStep, result: ExecutorResult | undefined): void {
  if (result?.output !== undefined) {
    step.output = result.output;
  }
}

/**
 * Find gates that fire after the given step ID.
 */
function gatesAfterStep(stepId: string, gates: ApprovalGate[]): ApprovalGate[] {
  return gates.filter((g) => g.afterStepId === stepId && g.status === 'pending');
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

/**
 * Run a pipeline plan to completion, handling retries, gates, and abort signals.
 *
 * @param plan             - The orchestrator plan (mutated in place).
 * @param executorRegistry - Map of executor name -> ExecutorDefinition.
 * @param context          - Executor context (dispatchCommand, store, signal, etc.).
 * @param callbacks        - Optional lifecycle callbacks.
 * @returns                The mutated plan.
 */
export async function runPipeline(
  plan: OrchestratorPlan,
  executorRegistry: Map<ExecutorName, ExecutorDefinition>,
  context: ExecutorContext,
  callbacks?: PipelineCallbacks,
): Promise<OrchestratorPlan> {
  // Build a resolveStepOutput function that closes over the plan's steps.
  // The caller's context.resolveStepOutput is replaced with this live version.
  //
  // COMPLETED steps only, exactly as `liveResolveAll` below: the two resolvers
  // answer the same question about the same plan, so a caller must not be able
  // to reach a step's retained diagnostic output through one of them and not
  // the other (see `ExecutorContext.resolveStepOutput`).
  //
  // Indexed loop with a null guard, also as below: `.find` does NOT skip an
  // array hole — it yields `undefined` — and one JSON round trip turns that
  // hole into a `null` whose first field read throws. This resolver is not a
  // corner: `auto_polish` is non-optional and calls it on every real run, so a
  // plan the main loop tolerates would still die here, and die blaming
  // `auto_polish` for a gap somewhere else entirely.
  const liveResolve = (stepIdOrExecutorName: string): Record<string, unknown> | undefined => {
    let byName: Record<string, unknown> | undefined;
    for (let i = 0; i < plan.steps.length; i += 1) {
      const step = plan.steps[i];
      if (!step || step.status !== 'completed' || !step.output) continue;
      // 1. An exact step ID match (e.g. 'step_0') wins outright.
      if (step.id === stepIdOrExecutorName) return step.output;
      // 2. Otherwise the FIRST executor-name match (e.g. 'scene_create') — and
      //    only the first, which is the trap `resolveStepOutputs` exists for.
      if (byName === undefined && step.executor === stepIdOrExecutorName) byName = step.output;
    }
    return byName;
  };

  // Every output for an executor name, not just the first.
  //
  // `liveResolve` above answers with the first match, which is wrong the moment
  // a plan runs the same executor twice — and this one does: `physics_enable`
  // is planned once for the blueprint cast and again for the world geometry.
  // A caller reading the singular resolver's `entityIds` silently gets half the
  // scene (see `ExecutorContext.resolveStepOutputs`).
  //
  // COMPLETED steps only. `retainDiagnosticOutput` deliberately keeps the output
  // of a step that FAILED — `verify_all_scenes` reports why the game cannot be
  // won and then returns `success: false` — so "has an output" and "worked" are
  // different questions here. A failed optional step is skipped and the plan
  // runs on, which is exactly when a caller folding these outputs together
  // would otherwise take a half-finished step's ids for finished work.
  //
  // Indexed loop with a null guard: `.filter`/`.map` skip an array hole
  // outright (a dropped step here is invisible — the ids just never arrive),
  // and one JSON round trip turns a hole into a `null` that a callback form
  // would dereference and throw on.
  const liveResolveAll = (executorName: string): Record<string, unknown>[] => {
    const out: Record<string, unknown>[] = [];
    for (let i = 0; i < plan.steps.length; i += 1) {
      const step = plan.steps[i];
      if (!step || step.executor !== executorName) continue;
      if (step.status !== 'completed') continue;
      if (step.output) out.push(step.output);
    }
    return out;
  };

  // Compose the effective context with the live resolvers — and the plan's own
  // brief (#9998), for the same reason: the steps were built from `plan.gdd`,
  // so an executor reading a fact off the brief (`scene_create` reads
  // `completionMode`) must read THAT one, never whatever the caller passed.
  const effectiveContext: ExecutorContext = {
    ...context,
    gdd: plan.gdd,
    resolveStepOutput: liveResolve,
    resolveStepOutputs: liveResolveAll,
  };

  // Write down any empty slot before anything reads the array, so a plan that
  // finishes still says a step was missing from it.
  recordEmptyStepSlots(plan);

  // Mark plan as executing
  setPlanStatus(plan, 'executing', callbacks);

  if (plan.steps.length === 0) {
    setPlanStatus(plan, 'completed', callbacks);
    return plan;
  }

  // Precompute step lookup map for O(1) dependency checks
  const stepMap = new Map<string, PlanStep>();
  // `for...of` does NOT skip a hole the way `.forEach` does — it yields
  // `undefined` — so the guard is doing real work here, not restating the loop
  // guard above.
  for (const s of plan.steps) {
    if (s) stepMap.set(s.id, s);
  }

  for (let i = 0; i < plan.steps.length; i++) {
    const step = plan.steps[i];
    plan.currentStepIndex = i;

    // An empty slot is a caller-supplied plan the runner did not build (see
    // `recordEmptyStepSlots`, which has already written it down). Dereferencing
    // one here throws inside `dependenciesMet` on the very first field read,
    // which takes down the whole run — so it is stepped over rather than
    // trusted.
    if (!step) continue;

    // Check abort signal before starting each new step
    if (context.signal.aborted) {
      // Mark all remaining steps as skipped and set plan to cancelled
      for (let j = i; j < plan.steps.length; j++) {
        skipStepAt(plan, j);
      }
      setPlanStatus(plan, 'cancelled', callbacks);
      return plan;
    }

    // Skip step if any dependency was not completed.
    // If the step is non-optional, this is a pipeline failure — a required
    // step cannot run because its upstream dependency failed/was skipped.
    if (!dependenciesMet(step, stepMap)) {
      setStepStatus(step, 'skipped');
      if (!step.optional) {
        step.error = {
          code: 'DEPENDENCY_FAILED',
          message: `Required step "${step.id}" skipped because a dependency was not completed`,
          userFacingMessage: 'A required step could not run because a previous step failed.',
          retryable: false,
        };
        setPlanStatus(plan, 'failed', callbacks);
        for (let j = i + 1; j < plan.steps.length; j++) {
          skipStepAt(plan, j);
        }
        return plan;
      }
      continue;
    }

    // Get the executor
    const executor = executorRegistry.get(step.executor);
    if (!executor) {
      // Unknown executor — treat as failed
      setStepStatus(step, 'failed');
      step.error = {
        code: 'UNKNOWN_EXECUTOR',
        message: `No executor registered for "${step.executor}"`,
        userFacingMessage: `Unknown step type: ${step.executor}`,
        retryable: false,
      };
      if (!step.optional) {
        setPlanStatus(plan, 'failed', callbacks);
        // Skip remaining steps
        for (let j = i + 1; j < plan.steps.length; j++) {
          skipStepAt(plan, j);
        }
        return plan;
      }
      continue;
    }

    // Execute with retries
    setStepStatus(step, 'running');

    let lastResult: ExecutorResult | undefined;
    let cancelledMidRetry = false;
    const maxAttempts = step.maxRetries + 1;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      // A cancel that lands while an attempt is in flight must not buy the
      // step another one. Each retry of a generation step is a fresh
      // multi-second provider call, so checking only between steps means the
      // user's cancel is honoured no sooner than the last retry's completion.
      if (attempt > 0 && context.signal.aborted) {
        cancelledMidRetry = true;
        break;
      }

      try {
        // Play can be pressed at any time of a build, above all while a gate waits for an answer (#10830).
        const stillRuns = MAKES_NOTHING.has(step.executor) ? null : await endRunningGame(effectiveContext);
        lastResult = stillRuns ?? await executor.execute(step.input, effectiveContext);
      } catch (err) {
        lastResult = {
          success: false,
          error: {
            code: 'EXCEPTION',
            message: err instanceof Error ? err.message : String(err),
            userFacingMessage: executor.userFacingErrorMessage,
            // An unexpected throw is presumed transient, so it is retried — with
            // one exception. `EngineDispatchThrewError` means a scene-replacing
            // command threw inside the engine, which may already have applied it
            // half-way, and the store has locked saving (#10202). Dispatching the
            // same command again onto that viewport is the one retry that cannot
            // help, whatever `maxRetries` the step carries.
            retryable: !(err instanceof EngineDispatchThrewError),
          },
        };
      }

      if (lastResult.success) {
        break;
      }
      // Don't retry non-recoverable errors (e.g. invalid input)
      if (lastResult.error && !lastResult.error.retryable) {
        break;
      }
    }

    // Retries were cut short by a cancel, so the step did not fail on its own
    // merits — report the plan as cancelled rather than failed. A step that
    // genuinely exhausted its retries (or failed non-retryably) still reports
    // failed below, even if a cancel happened to land alongside it.
    if (cancelledMidRetry) {
      setStepStatus(step, 'skipped');
      step.error = lastResult?.error;
      retainDiagnosticOutput(step, lastResult);
      for (let j = i + 1; j < plan.steps.length; j++) {
        skipStepAt(plan, j);
      }
      setPlanStatus(plan, 'cancelled', callbacks);
      return plan;
    }

    if (lastResult?.success) {
      setStepStatus(step, 'completed');
      step.output = lastResult.output ?? {};
      callbacks?.onStepComplete?.(step.id, lastResult);
    } else {
      // All attempts failed
      if (step.optional) {
        setStepStatus(step, 'skipped');
        step.error = lastResult?.error;
        retainDiagnosticOutput(step, lastResult);
        callbacks?.onStepComplete?.(step.id, lastResult ?? { success: false });
      } else {
        setStepStatus(step, 'failed');
        step.error = lastResult?.error;
        retainDiagnosticOutput(step, lastResult);
        callbacks?.onStepComplete?.(step.id, lastResult ?? { success: false });
        setPlanStatus(plan, 'failed', callbacks);
        // Skip remaining steps
        for (let j = i + 1; j < plan.steps.length; j++) {
          skipStepAt(plan, j);
        }
        return plan;
      }
    }

    // Check approval gates after each completed step
    if (step.status === 'completed') {
      const gates = gatesAfterStep(step.id, plan.approvalGates);
      for (const gate of gates) {
        let decision: 'approved' | 'rejected' = 'approved';
        if (callbacks?.onGateReached) {
          decision = await callbacks.onGateReached(gate);
        }
        gate.status = decision;

        if (decision === 'rejected') {
          setPlanStatus(plan, 'cancelled', callbacks);
          // Skip all remaining steps
          for (let j = i + 1; j < plan.steps.length; j++) {
            skipStepAt(plan, j);
          }
          return plan;
        }
      }
    }
  }

  // Every optional step has had its chance by now, so this is the first moment
  // the full list of quiet drops exists. A plan that returned early is already
  // reporting `failed` or `cancelled` with the offending step's own error, so
  // the notice would be redundant there — it is the plan that finishes
  // "completed" while missing pieces that needs saying out loud.
  recordSkippedOptionalSteps(plan);

  // If we reach here without failure or cancellation, plan is complete
  if (plan.status !== 'failed' && plan.status !== 'cancelled') {
    setPlanStatus(plan, 'completed', callbacks);
  }

  return plan;
}
