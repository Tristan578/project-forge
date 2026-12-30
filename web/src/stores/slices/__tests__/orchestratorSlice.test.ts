import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createSliceStore } from './sliceTestTemplate';
import {
  _forgetProjectPlans,
  keepPlanForCheckout,
  BUILD_LEFT_MESSAGE,
  createOrchestratorSlice,
  INSUFFICIENT_TOKENS_MESSAGE,
  RESERVATION_UNCONFIRMED_MESSAGE,
  SIGNED_OUT_MESSAGE,
  ENGINE_NOT_READY_MESSAGE,
  PLAN_REJECTED_MESSAGE,
  RATE_LIMITED_MESSAGE,
  ACCOUNT_BLOCKED_MESSAGE,
  isOrchestratorRunLive,
  _setAbortController,
  _getGateResolver,
} from '../orchestratorSlice';
import type { OrchestratorSlice } from '../orchestratorSlice';
import type {
  OrchestratorPlan,
  PlanStep,
  ApprovalGate,
  TokenEstimate,
  ExecutorResult,
  ExecutorContext,
  ObservedEntity,
} from '@/lib/game-creation/types';
import { runPipeline } from '@/lib/game-creation/pipelineRunner';
import type { PipelineCallbacks } from '@/lib/game-creation/pipelineRunner';
import {
  recordEntityObservation,
  readEntityObservation,
  clearEntityObservations,
} from '@/lib/game-creation/engineObservation';
import { getCommandDispatcher } from '@/stores/editorStore';
import { captureException } from '@/lib/monitoring/sentry-client';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('@/lib/game-creation/planBuilder', () => ({
  buildPlan: vi.fn().mockReturnValue(makeMockPlan()),
}));

vi.mock('@/lib/game-creation/pipelineRunner', () => ({
  runPipeline: vi.fn().mockResolvedValue(makeMockPlan()),
}));

vi.mock('@/lib/game-creation/executors', () => ({
  EXECUTOR_REGISTRY: new Map(),
}));

vi.mock('@/lib/monitoring/sentry-client', () => ({
  captureException: vi.fn(),
}));

/**
 * `setProjectType` is on the mock because the pipeline must not call it: that is for
 * `scene_create`. It has to be a stable spy across
 * `getState()` calls (the slice reads state more than once), so the mocked state
 * object is a module-level singleton rather than a fresh literal per call.
 */
const mockEditorState = {
  projectId: 'a',
  activeSceneId: 'mine',
  setProjectType: vi.fn(),
};

vi.mock('@/stores/editorStore', () => ({
  getCommandDispatcher: vi.fn().mockReturnValue(vi.fn()),
  getCommandBatchDispatcher: vi.fn().mockReturnValue(null),
  useEditorStore: { getState: vi.fn(() => mockEditorState) },
}));

const forgetBuiltScenes = vi.hoisted(() => vi.fn());
vi.mock('@/lib/projects/leftBuild', () => ({ forgetBuiltScenes }));

vi.mock('@/stores/userStore', () => ({
  useUserStore: {
    getState: vi.fn().mockReturnValue({
      tier: 'hobbyist',
      tokenBalance: { total: 10000, monthlyRemaining: 8000, monthlyTotal: 10000, addon: 2000, nextRefillDate: null },
    }),
  },
}));

// Mock fetch for the decompose endpoint and the pipeline token budget.
const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

/**
 * The default answer for every fetch a test did not queue a response for.
 * `runPipelineFromPlan` reserves the build's tokens before its first engine
 * command and releases them in its `finally` (#6831), so every run makes these
 * two calls; a reserve returns `res-default`.
 */
function defaultFetch(url: string, opts?: { body?: unknown }) {
  const body = typeof opts?.body === 'string' ? (JSON.parse(opts.body) as { action?: string }) : {};
  if (url === '/api/game/pipeline' && body.action === 'reserve') {
    return Promise.resolve({
      ok: true,
      json: async () => ({ reservationId: 'res-default', remaining: { total: 9300 } }),
    });
  }
  return Promise.resolve({ ok: true, json: async () => ({}) });
}

/** The bodies of every POST to the pipeline budget route, in call order. */
function budgetCalls(): Array<{ action: string; reservationId?: string; actualUsed?: number; estimatedTotal?: number }> {
  return mockFetch.mock.calls
    .filter(([url]) => url === '/api/game/pipeline')
    .map(([, opts]) => JSON.parse((opts as { body: string }).body));
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeMockPlan(): OrchestratorPlan {
  const steps: PlanStep[] = [
    { id: 'step_0', executor: 'plan_present', input: {}, dependsOn: [], maxRetries: 1, optional: false, status: 'pending' },
    { id: 'step_1', executor: 'scene_create', input: { name: 'Level 1' }, dependsOn: ['step_0'], maxRetries: 1, optional: false, status: 'pending' },
    { id: 'step_2', executor: 'entity_setup', input: {}, dependsOn: ['step_1'], maxRetries: 1, optional: false, status: 'pending' },
  ];

  const approvalGates: ApprovalGate[] = [
    { id: 'gate_plan', label: 'Review plan', description: 'Check before building', afterStepId: 'step_0', status: 'pending', displayData: {} },
  ];

  const tokenEstimate: TokenEstimate = {
    breakdown: [{ category: 'Engine operations', estimatedTokens: 0, variance: 0 }],
    totalEstimated: 500,
    totalVarianceHigh: 700,
    totalVarianceLow: 300,
    userTier: 'Starter tier',
    sufficientBalance: true,
  };

  return {
    id: 'plan-1',
    projectId: 'proj-1',
    prompt: 'test game',
    gdd: {
      id: 'gdd-1',
      title: 'Test Game',
      description: 'A test game',
      systems: [],
      scenes: [],
      assetManifest: [],
      estimatedScope: 'small',
      styleDirective: 'default',
      feelDirective: { mood: 'fun', pacing: 'medium', weight: 'medium', referenceGames: [], oneLiner: 'A test game' },
      constraints: [],
      projectType: '3d',
    },
    steps,
    approvalGates,
    tokenEstimate,
    status: 'planning',
    currentStepIndex: 0,
    createdAt: Date.now(),
  };
}

function makeMockGdd() {
  return {
    id: 'gdd-1',
    title: 'Test Game',
    description: 'A test game',
    systems: [],
    scenes: [],
    assetManifest: [],
    estimatedScope: 'small',
    styleDirective: 'default',
    feelDirective: { mood: 'fun', pacing: 'medium', weight: 'medium', referenceGames: [], oneLiner: 'test' },
    constraints: [],
    projectType: '3d',
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('orchestratorSlice', () => {
  let store: ReturnType<typeof createSliceStore<OrchestratorSlice>>;

  beforeEach(() => {
    store = createSliceStore(createOrchestratorSlice);
    // A module-factory vi.fn keeps its call history across restoreAllMocks, so
    // without this a Sentry assertion is only meaningful in the first test
    // that reaches it, and a "not called" one depends on test order.
    vi.mocked(captureException).mockClear();
    mockFetch.mockReset();
    mockFetch.mockImplementation(defaultFetch);
    // `runPipeline` is a bare `vi.fn()` from the module factory, and
    // `vi.restoreAllMocks()` does NOT clear a `vi.fn()`'s implementation in
    // vitest 4 — so a test that installs a persistent `mockImplementation`
    // leaks it into every test that follows and the suite becomes
    // order-dependent. Reset it here and re-establish the factory default the
    // tests which install no implementation of their own rely on
    // (PF-1229 round-2 finding #6).
    vi.mocked(runPipeline).mockReset();
    vi.mocked(runPipeline).mockResolvedValue(makeMockPlan());
    _setAbortController(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('initial state', () => {
    it('starts with idle status and null plan', () => {
      const state = store.getState();
      expect(state.orchestratorStatus).toBe('idle');
      expect(state.currentPlan).toBeNull();
      expect(state.currentStepIndex).toBe(0);
      expect(state.stepStatuses).toEqual({});
      expect(state.pendingGate).toBeNull();
      expect(state.tokenEstimate).toBeNull();
      expect(state.reservationId).toBeNull();
      expect(state.orchestratorError).toBeNull();
      expect(state.orchestratorWarnings).toEqual([]);
      expect(Array.from(state.autoApproveGateIds)).toEqual([]);
    });
  });

  describe('startDecomposition', () => {
    it('sets status to decomposing and calls decompose endpoint', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ gdd: makeMockGdd() }),
      });

      const promise = store.getState().startDecomposition('make a platformer', '3d');

      // Should be decomposing immediately
      expect(store.getState().orchestratorStatus).toBe('decomposing');

      await promise;

      // Should transition through planning to awaiting_approval
      expect(store.getState().orchestratorStatus).toBe('awaiting_approval');
      expect(store.getState().currentPlan).not.toBeNull();
      expect(store.getState().tokenEstimate).not.toBeNull();
    });

    // #6831 review: the reservation is a real deduction (`deductTokens`) that
    // only an explicit release refunds. A plan waiting for the user's answer,
    // a closed tab or a reload must not be holding the build's tokens.
    it('reserves nothing: the plan waits for "build" with the balance untouched', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ gdd: makeMockGdd() }),
      });

      await store.getState().startDecomposition('make a platformer', '3d');

      expect(store.getState().orchestratorStatus).toBe('awaiting_approval');
      expect(store.getState().reservationId).toBeNull();
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch.mock.calls[0]?.[0]).toBe('/api/game/decompose');
      expect(budgetCalls()).toEqual([]);
    });

    it('sets status to failed on fetch error', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ error: 'LLM failure' }),
      });

      await store.getState().startDecomposition('bad prompt', '3d');

      expect(store.getState().orchestratorStatus).toBe('failed');
      expect(store.getState().orchestratorError).toBe('LLM failure');
    });

    it('prefers the human-readable message over the machine code when the response carries both', async () => {
      // /api/game/decompose's generic failure branch sends both fields:
      // `error: 'decomposition_failed'` (a machine code) and `message` (the
      // human-readable text). Picking `error` first surfaced the code itself
      // to the user instead of the sentence meant for them.
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({
          error: 'decomposition_failed',
          message: 'Failed to generate game design. Please try again.',
        }),
      });

      await store.getState().startDecomposition('bad prompt', '3d');

      expect(store.getState().orchestratorStatus).toBe('failed');
      expect(store.getState().orchestratorError).toBe(
        'Failed to generate game design. Please try again.',
      );
    });

    it('sets status to failed on network error', async () => {
      mockFetch.mockRejectedValueOnce(new Error('Network error'));

      await store.getState().startDecomposition('make a game', '3d');

      expect(store.getState().orchestratorStatus).toBe('failed');
      expect(store.getState().orchestratorError).toBe('Network error');
    });

    it('clears previous state before starting', async () => {
      // Set up some previous state
      store.getState().setPlan(makeMockPlan());
      store.setState({ orchestratorError: 'old error', reservationId: 'old-res' });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ gdd: makeMockGdd() }),
      });

      await store.getState().startDecomposition('new game', '2d');

      expect(store.getState().orchestratorError).toBeNull();
      expect(store.getState().reservationId).toBeNull();
    });

    it('respects cancellation during decomposing phase', async () => {
      // Simulate fetch that rejects with AbortError when signal fires
      mockFetch.mockImplementationOnce((_url: string, opts?: { signal?: AbortSignal }) => {
        return new Promise((_resolve, reject) => {
          if (opts?.signal) {
            opts.signal.addEventListener('abort', () => {
              reject(new DOMException('The operation was aborted.', 'AbortError'));
            });
          }
        });
      });

      const promise = store.getState().startDecomposition('make a game', '3d');

      expect(store.getState().orchestratorStatus).toBe('decomposing');

      // Cancel while decomposing — aborts the fetch
      store.getState().cancelPipeline();
      expect(store.getState().orchestratorStatus).toBe('cancelled');

      await promise;

      // Status must remain cancelled, not overwritten to awaiting_approval or failed
      expect(store.getState().orchestratorStatus).toBe('cancelled');
      expect(store.getState().orchestratorError).toBeNull();
    });
  });

  describe('setPlan', () => {
    it('populates plan, token estimate, and step statuses', () => {
      const plan = makeMockPlan();
      store.getState().setPlan(plan);

      expect(store.getState().currentPlan).toBe(plan);
      expect(store.getState().tokenEstimate).toBe(plan.tokenEstimate);
      expect(store.getState().stepStatuses).toEqual({
        step_0: 'pending',
        step_1: 'pending',
        step_2: 'pending',
      });
      expect(store.getState().currentStepIndex).toBe(0);
    });
  });

  describe('updateStepStatus', () => {
    it('updates the denormalized step status map', () => {
      store.getState().setPlan(makeMockPlan());

      store.getState().updateStepStatus('step_0', 'running');
      expect(store.getState().stepStatuses.step_0).toBe('running');

      store.getState().updateStepStatus('step_0', 'completed');
      expect(store.getState().stepStatuses.step_0).toBe('completed');
    });

    it('does not affect other step statuses', () => {
      store.getState().setPlan(makeMockPlan());

      store.getState().updateStepStatus('step_0', 'completed');
      expect(store.getState().stepStatuses.step_1).toBe('pending');
      expect(store.getState().stepStatuses.step_2).toBe('pending');
    });
  });

  describe('gate resolution', () => {
    it('setPendingGate stores the gate', () => {
      const gate: ApprovalGate = {
        id: 'gate_plan',
        label: 'Review plan',
        description: 'Check it',
        afterStepId: 'step_0',
        status: 'pending',
        displayData: {},
      };

      store.getState().setPendingGate(gate);
      expect(store.getState().pendingGate).toBe(gate);
    });

    it('resolveGate approved clears gate and sets executing', () => {
      const gate: ApprovalGate = {
        id: 'gate_plan',
        label: 'Review plan',
        description: 'Check it',
        afterStepId: 'step_0',
        status: 'pending',
        displayData: {},
      };

      store.getState().setPendingGate(gate);
      store.setState({ orchestratorStatus: 'awaiting_approval' });

      store.getState().resolveGate('approved');

      expect(store.getState().pendingGate).toBeNull();
      expect(store.getState().orchestratorStatus).toBe('executing');
    });

    it('resolveGate rejected clears gate and sets cancelled', () => {
      const gate: ApprovalGate = {
        id: 'gate_plan',
        label: 'Review plan',
        description: 'Check it',
        afterStepId: 'step_0',
        status: 'pending',
        displayData: {},
      };

      store.getState().setPendingGate(gate);
      store.setState({ orchestratorStatus: 'awaiting_approval' });

      store.getState().resolveGate('rejected');

      expect(store.getState().pendingGate).toBeNull();
      expect(store.getState().orchestratorStatus).toBe('cancelled');
    });
  });

  describe('cancelPipeline', () => {
    it('aborts the controller and sets cancelled status', () => {
      const ac = new AbortController();
      _setAbortController(ac);

      store.setState({ orchestratorStatus: 'executing' });
      store.getState().cancelPipeline();

      expect(ac.signal.aborted).toBe(true);
      expect(store.getState().orchestratorStatus).toBe('cancelled');
    });

    it('resolves pending gate as rejected', () => {
      // Simulate a pending gate resolver
      const gate: ApprovalGate = {
        id: 'gate_plan',
        label: 'Review',
        description: '',
        afterStepId: 'step_0',
        status: 'pending',
        displayData: {},
      };
      store.getState().setPendingGate(gate);

      // Manually set a gate resolver via the callback path
      // (In real code, runPipelineFromPlan sets this)
      store.getState().cancelPipeline();

      expect(store.getState().pendingGate).toBeNull();
      expect(store.getState().orchestratorStatus).toBe('cancelled');
    });
  });

  describe('resetOrchestrator', () => {
    it('returns to idle initial state', () => {
      // Set up some state
      store.getState().setPlan(makeMockPlan());
      store.setState({
        orchestratorStatus: 'completed',
        orchestratorError: 'some error',
        orchestratorWarnings: [
          { stepId: 'step_1', executor: 'camera_setup', message: 'it will not move' },
        ],
        currentStepIndex: 5,
        reservationId: 'res-123',
      });

      store.getState().resetOrchestrator();

      const state = store.getState();
      expect(state.orchestratorStatus).toBe('idle');
      expect(state.currentPlan).toBeNull();
      expect(state.currentStepIndex).toBe(0);
      expect(state.stepStatuses).toEqual({});
      expect(state.pendingGate).toBeNull();
      expect(state.tokenEstimate).toBeNull();
      expect(state.reservationId).toBeNull();
      expect(state.orchestratorError).toBeNull();
      expect(state.orchestratorWarnings).toEqual([]);
      expect(Array.from(state.autoApproveGateIds)).toEqual([]);
    });
  });

  describe('setOrchestratorStatus', () => {
    it('sets the status directly', () => {
      store.getState().setOrchestratorStatus('executing');
      expect(store.getState().orchestratorStatus).toBe('executing');
    });
  });

  describe('setCurrentStepIndex', () => {
    it('updates the current step index', () => {
      store.getState().setCurrentStepIndex(3);
      expect(store.getState().currentStepIndex).toBe(3);
    });
  });

  describe('runPipelineFromPlan', () => {
    it('fails with error when no plan is set', async () => {
      await store.getState().runPipelineFromPlan();

      expect(store.getState().orchestratorStatus).toBe('failed');
      expect(store.getState().orchestratorError).toBe('No plan to execute');
    });

    // Nothing ran and nothing was reserved, so the plan goes back to waiting
    // for "build" with the reason, not to 'failed' (whose way on is a paid
    // re-design). The same plan builds once the engine is there.
    it('does not paint a live status over a store reset while it checked for the engine', async () => {
      const plan = makeMockPlan();
      store.getState().setPlan(plan);
      const editorStore = await import('@/stores/editorStore');
      (editorStore.getCommandDispatcher as ReturnType<typeof vi.fn>).mockImplementationOnce(() => {
        // The user resets while the run looks for the engine.
        store.getState().resetOrchestrator();
        return null;
      });

      await store.getState().runPipelineFromPlan();

      expect(store.getState().orchestratorStatus).toBe('idle');
      expect(store.getState().orchestratorError).toBeNull();
    });

    it('returns the plan to the review when the engine is not loaded, and builds it on retry', async () => {
      const plan = makeMockPlan();
      store.getState().setPlan(plan);
      const { getCommandDispatcher } = await import('@/stores/editorStore');
      (getCommandDispatcher as ReturnType<typeof vi.fn>).mockReturnValueOnce(null);

      await store.getState().runPipelineFromPlan();

      expect(store.getState().orchestratorStatus).toBe('awaiting_approval');
      expect(store.getState().orchestratorError).toBe(ENGINE_NOT_READY_MESSAGE);
      expect(store.getState().currentPlan).toBe(plan);
      expect(Object.values(store.getState().stepStatuses).every((st) => st === 'pending')).toBe(true);
      expect(runPipeline).not.toHaveBeenCalled();

      await store.getState().runPipelineFromPlan();

      expect(runPipeline).toHaveBeenCalledOnce();
      expect(store.getState().orchestratorError).toBeNull();
    });

    it('calls runPipeline when plan and engine are available', async () => {
      store.getState().setPlan(makeMockPlan());

      const { runPipeline } = await import('@/lib/game-creation/pipelineRunner');

      await store.getState().runPipelineFromPlan();

      expect(runPipeline).toHaveBeenCalledOnce();
    });

    // The plan can wait for approval, and be rejected, while the author's own scene is open. A save
    // writes the engine's type into it, so only `scene_create` sets it, once that scene is gone.
    it.each(['2d', '3d'] as const)('leaves the open scene the kind it is, and hands %s to the steps (#10744)', async (projectType) => {
      const plan = makeMockPlan();
      plan.gdd.projectType = projectType;
      store.getState().setPlan(plan);
      await store.getState().runPipelineFromPlan();
      expect(mockEditorState.setProjectType).not.toHaveBeenCalled();
      expect(vi.mocked(runPipeline).mock.lastCall?.[2].projectType).toBe(projectType);
    });
  });

  /**
   * `OrchestratorPlan.steps` is typed as a non-nullable `PlanStep[]`, but
   * `setPlan` is public and a plan can legitimately arrive with a hole or an
   * explicit `null` slot (a step the planner decided not to schedule).
   * `deriveStepStatuses` already tolerates this (indexed loop, `if (!step)
   * continue`), but `onStepComplete`'s `plan.steps.findIndex(s => s.id ===
   * stepId)` did not: `findIndex` visits every index including holes,
   * invoking its predicate with `undefined`, so `s.id` threw before
   * `runPipeline`'s own tolerance of the gap was ever reached
   * (PF-1229 finding #2).
   */
  describe('sparse plan tolerance in onStepComplete', () => {
    function makeSparsePlan(): OrchestratorPlan {
      const plan = makeMockPlan();
      return {
        ...plan,
        steps: [
          plan.steps[0],
          null as unknown as PlanStep,
          plan.steps[2],
        ] as PlanStep[],
      };
    }

    it('does not fail the run when a completed step is reported past a null slot', async () => {
      const plan = makeSparsePlan();
      store.getState().setPlan(plan);

      const { runPipeline } = await import('@/lib/game-creation/pipelineRunner');
      (runPipeline as ReturnType<typeof vi.fn>).mockImplementationOnce(
        async (
          _plan: unknown,
          _registry: unknown,
          _ctx: unknown,
          callbacks: PipelineCallbacks,
        ) => {
          // The real runner writes the step's status onto the plan BEFORE it
          // fires the callback, and the finally block re-reads the plan once
          // the run settles — so a fake runner that only fires the callback
          // would leave the plan saying 'pending' and the re-read would
          // rewind what the callback set (same convention as
          // `runWithStepResults` above).
          const step = plan.steps.find((s) => s && s.id === 'step_2');
          if (step) step.status = 'completed';
          callbacks.onStepComplete?.('step_2', { success: true });
          return plan;
        },
      );

      await store.getState().runPipelineFromPlan();

      // A throw inside onStepComplete is swallowed by runPipelineFromPlan's
      // outer try/catch and surfaces as a failed run with an unrelated-looking
      // "Cannot read properties of undefined" message, not a hard crash — but
      // exactly as wrong: the step DID complete and the UI must say so.
      expect(store.getState().orchestratorStatus).not.toBe('failed');
      expect(store.getState().orchestratorError).toBeNull();
      expect(store.getState().stepStatuses['step_2']).toBe('completed');
    });
  });

  /**
   * An abandoned run keeps writing to the store.
   *
   * `resetOrchestrator` now calls `.abort()`, but an abort is COOPERATIVE:
   * the runner checks `ctx.signal` between steps, so a step already in flight
   * still settles and still fires its callbacks, and the promise chain still
   * reaches the `catch`/`finally`. If the user has reset and started a
   * DIFFERENT plan in the meantime, four separate writers would paint the
   * abandoned run's progress onto the new plan — `onStepComplete`
   * (`step_${n}` ids collide across plans by construction),
   * `onPlanStatusChange` (reports the new run completed/failed
   * mid-execution), the `catch` (fails it outright) and the `finally` fold.
   * Every one of them is gated on run identity (PF-1229 finding #4).
   *
   * Each case here drives the callbacks LATE — after `setPlan(planB)` — which
   * is the only way to exercise the three non-`finally` writers: a fake runner
   * that fires no callbacks after the reset can only ever prove the `finally`
   * guard.
   */
  describe('stale-run guard on resetOrchestrator race', () => {
    /**
     * Start planA's run, hand back a promise that never settles on its own,
     * and capture the callbacks + context the slice passed in so the test can
     * drive them by hand after the reset.
     */
    async function startAbandonedRun(): Promise<{
      planA: OrchestratorPlan;
      planB: OrchestratorPlan;
      callbacks: PipelineCallbacks;
      ctx: { signal: AbortSignal };
      settle: (plan: OrchestratorPlan) => void;
      reject: (err: Error) => void;
      runPromise: Promise<void>;
    }> {
      const planA = makeMockPlan();
      store.getState().setPlan(planA);

      const { runPipeline } = await import('@/lib/game-creation/pipelineRunner');
      let capturedCallbacks!: PipelineCallbacks;
      let capturedCtx!: { signal: AbortSignal };
      let settle!: (plan: OrchestratorPlan) => void;
      let reject!: (err: Error) => void;
      let markCalled!: () => void;
      const called = new Promise<void>((resolve) => {
        markCalled = resolve;
      });
      const pending = new Promise<OrchestratorPlan>((resolve, rejectFn) => {
        settle = resolve;
        reject = rejectFn;
      });
      (runPipeline as ReturnType<typeof vi.fn>).mockImplementationOnce(
        (
          _plan: unknown,
          _registry: unknown,
          ctx: { signal: AbortSignal },
          callbacks: PipelineCallbacks,
        ) => {
          capturedCtx = ctx;
          capturedCallbacks = callbacks;
          markCalled();
          return pending;
        },
      );

      const runPromise = store.getState().runPipelineFromPlan();
      // Wait for the runner to actually be CALLED rather than counting
      // microtasks: `runPipelineFromPlan` awaits three dynamic imports first,
      // and a fixed number of `await Promise.resolve()` hops is a guess that
      // silently stops covering this the moment another await is added.
      await called;

      // The user resets and starts a brand-new plan while planA's run is
      // still in flight.
      store.getState().resetOrchestrator();
      const planB = makeMockPlan();
      store.getState().setPlan(planB);

      return { planA, planB, callbacks: capturedCallbacks, ctx: capturedCtx, settle, reject, runPromise };
    }

    it('aborts the in-flight run rather than only dropping the handle', async () => {
      const planA = makeMockPlan();
      store.getState().setPlan(planA);

      const { runPipeline } = await import('@/lib/game-creation/pipelineRunner');
      let capturedSignal!: AbortSignal;
      let settle!: (plan: OrchestratorPlan) => void;
      let markCalled!: () => void;
      const called = new Promise<void>((resolve) => {
        markCalled = resolve;
      });
      const pending = new Promise<OrchestratorPlan>((resolve) => {
        settle = resolve;
      });
      (runPipeline as ReturnType<typeof vi.fn>).mockImplementationOnce(
        (_plan: unknown, _registry: unknown, ctx: { signal: AbortSignal }) => {
          capturedSignal = ctx.signal;
          markCalled();
          return pending;
        },
      );

      const runPromise = store.getState().runPipelineFromPlan();
      await called;

      expect(capturedSignal.aborted).toBe(false);

      store.getState().resetOrchestrator();

      // The runner honours `ctx.signal`; nulling the handle without aborting
      // left the abandoned run doing real engine work for the rest of its life.
      expect(capturedSignal.aborted).toBe(true);

      settle(planA);
      await runPromise;
    });

    it("does not let an abandoned run's finally-block write clobber a newer plan", async () => {
      const { planA, planB, settle, runPromise } = await startAbandonedRun();

      // planA is only now reported complete, after planB is already on
      // screen. The real runner writes step status onto the plan object
      // before resolving, so mirror that here.
      planA.steps[0] = { ...planA.steps[0], status: 'completed' };
      settle(planA);
      await runPromise;

      // planB never ran step_0 — its own freshly-derived 'pending' status
      // must survive, not be overwritten by planA's stale fold.
      expect(store.getState().currentPlan).toBe(planB);
      expect(store.getState().stepStatuses['step_0']).toBe('pending');
    });

    it('ignores a late onStepComplete from the abandoned run', async () => {
      const { planA, callbacks, settle, runPromise } = await startAbandonedRun();

      // planA's runner finally gets around to reporting step_0 — long after
      // planB replaced it. `step_0` exists in BOTH plans, so an unguarded
      // write lands squarely on planB's own step.
      callbacks.onStepComplete?.('step_0', {
        success: true,
        output: { warning: 'stale note from the abandoned run' },
      });

      expect(store.getState().stepStatuses['step_0']).toBe('pending');
      expect(store.getState().orchestratorWarnings).toEqual([]);
      expect(store.getState().currentStepIndex).toBe(0);

      settle(planA);
      await runPromise;

      expect(store.getState().stepStatuses['step_0']).toBe('pending');
      expect(store.getState().orchestratorWarnings).toEqual([]);
    });

    it('ignores a late onPlanStatusChange from the abandoned run', async () => {
      const { planA, callbacks, settle, runPromise } = await startAbandonedRun();

      // `setPlan` leaves the status alone, so the store is still 'idle' from
      // the reset — a fresh plan awaiting the user, not a finished run.
      expect(store.getState().orchestratorStatus).toBe('idle');

      callbacks.onPlanStatusChange?.('completed');
      expect(store.getState().orchestratorStatus).toBe('idle');

      callbacks.onPlanStatusChange?.('failed');
      expect(store.getState().orchestratorStatus).toBe('idle');

      settle(planA);
      await runPromise;

      expect(store.getState().orchestratorStatus).toBe('idle');
      expect(store.getState().orchestratorError).toBeNull();
    });

    it('ignores a late throw from the abandoned run', async () => {
      const { reject, runPromise } = await startAbandonedRun();

      // The abort provoked by `resetOrchestrator` surfaces here as a rejected
      // run. Reporting it would mark the plan the user just started as failed.
      reject(new Error('pipeline aborted'));
      await runPromise;

      expect(store.getState().orchestratorStatus).toBe('idle');
      expect(store.getState().orchestratorError).toBeNull();
      expect(store.getState().stepStatuses['step_0']).toBe('pending');
    });

    /**
     * Start a run for whatever plan is CURRENTLY live, capturing its context
     * and callbacks the same way `startAbandonedRun` does.
     *
     * The two guards below are about what a superseded run must not damage,
     * and neither is observable without a real second run to damage: a stale
     * `finally` can only clobber an abort handle some live run owns, and a
     * stale `onGateReached` can only clobber a `_gateResolver` some live run
     * is parked on. A fixture with only the abandoned run in it passes either
     * way.
     */
    async function startLiveRun(): Promise<{
      callbacks: PipelineCallbacks;
      ctx: { signal: AbortSignal };
      settle: (plan: OrchestratorPlan) => void;
      runPromise: Promise<void>;
    }> {
      const { runPipeline } = await import('@/lib/game-creation/pipelineRunner');
      let capturedCallbacks!: PipelineCallbacks;
      let capturedCtx!: { signal: AbortSignal };
      let settle!: (plan: OrchestratorPlan) => void;
      let markCalled!: () => void;
      const called = new Promise<void>((resolve) => {
        markCalled = resolve;
      });
      const pending = new Promise<OrchestratorPlan>((resolve) => {
        settle = resolve;
      });
      (runPipeline as ReturnType<typeof vi.fn>).mockImplementationOnce(
        (
          _plan: unknown,
          _registry: unknown,
          ctx: { signal: AbortSignal },
          callbacks: PipelineCallbacks,
        ) => {
          capturedCtx = ctx;
          capturedCallbacks = callbacks;
          markCalled();
          return pending;
        },
      );

      const runPromise = store.getState().runPipelineFromPlan();
      await called;

      return { callbacks: capturedCallbacks, ctx: capturedCtx, settle, runPromise };
    }

    it('unparks a superseded onGateReached without repainting the live gate', async () => {
      const {
        planA,
        planB,
        callbacks: staleCallbacks,
        settle: settleStale,
        runPromise: stalePromise,
      } = await startAbandonedRun();

      // planB is the live run now, and it parks at its OWN gate.
      const live = await startLiveRun();
      const liveGate = planB.approvalGates[0];
      const liveGatePromise = live.callbacks.onGateReached?.(liveGate);
      expect(store.getState().pendingGate).toBe(liveGate);
      expect(store.getState().orchestratorStatus).toBe('awaiting_approval');
      const liveResolver = _getGateResolver();
      expect(liveResolver).not.toBeNull();

      // planA's runner only NOW reaches its gate. `pipelineRunner` checks
      // `ctx.signal` at the top of each step iteration, so a step that settled
      // just before the reset still arrives here with no abort check in
      // between. It must be answered — an unresolved gate parks the abandoned
      // run forever, so its `finally` never runs and the token reservation
      // leaks for the rest of the session — but answering it must not touch
      // the live run's gate state.
      await expect(staleCallbacks.onGateReached?.(planA.approvalGates[0])).resolves.toBe(
        'rejected',
      );

      expect(store.getState().pendingGate).toBe(liveGate);
      expect(store.getState().orchestratorStatus).toBe('awaiting_approval');
      // Identity, not merely non-null: an unguarded stale gate overwrites
      // `_gateResolver` with its own, and the user's Approve then unparks the
      // ABANDONED run while the live one stays stuck.
      expect(_getGateResolver()).toBe(liveResolver);

      // Unwind both runs so neither leaks into the next test.
      store.getState().resolveGate('approved');
      await expect(liveGatePromise).resolves.toBe('approved');
      settleStale(planA);
      live.settle(planB);
      await Promise.all([stalePromise, live.runPromise]);
    });

    it("does not let an abandoned run's finally-block drop the live run's abort handle", async () => {
      const { planA, planB, settle: settleStale, runPromise: stalePromise } =
        await startAbandonedRun();

      const live = await startLiveRun();
      expect(live.ctx.signal.aborted).toBe(false);

      // planA settles LAST — after `runPipelineFromPlan` handed the shared
      // module-level handle to planB's run.
      settleStale(planA);
      await stalePromise;

      // The live run must still be cancellable. An unguarded `finally` nulls
      // `_abortController` here, and both `cancelPipeline` and
      // `resetOrchestrator` no-op silently on a null handle — so the defect
      // presents as a Cancel button that changes the status and stops nothing.
      store.getState().cancelPipeline();
      expect(live.ctx.signal.aborted).toBe(true);

      live.settle(planB);
      await live.runPromise;
    });

    it('lets a run parked at a gate unwind when the user resets', async () => {
      const plan = makeMockPlan();
      store.getState().setPlan(plan);

      const { runPipeline } = await import('@/lib/game-creation/pipelineRunner');
      let decision: 'approved' | 'rejected' | undefined;
      let markCalled!: () => void;
      const called = new Promise<void>((resolve) => {
        markCalled = resolve;
      });
      (runPipeline as ReturnType<typeof vi.fn>).mockImplementationOnce(
        async (
          _plan: unknown,
          _registry: unknown,
          _ctx: unknown,
          callbacks: PipelineCallbacks,
        ) => {
          // `pipelineRunner` awaits this gate BARE, so the entire run is parked
          // on it until something resolves the promise.
          const onGateReached = callbacks.onGateReached;
          if (!onGateReached) {
            throw new Error('runPipeline was given no onGateReached callback');
          }
          const gatePromise = onGateReached(plan.approvalGates[0]);
          markCalled();
          decision = await gatePromise;
          return plan;
        },
      );

      const runPromise = store.getState().runPipelineFromPlan();
      await called;
      expect(store.getState().orchestratorStatus).toBe('awaiting_approval');
      expect(_getGateResolver()).not.toBeNull();

      store.getState().resetOrchestrator();

      // An `AbortSignal` does not settle a promise. If `resetOrchestrator` only
      // DROPPED the resolver, this await would never return: the run would sit
      // at the gate for the rest of the session, its `finally` would never run
      // and the token reservation would never be released. A regression here
      // therefore reads as a test timeout, which is the accurate symptom.
      await runPromise;
      expect(decision).toBe('rejected');
      expect(_getGateResolver()).toBeNull();
      expect(store.getState().pendingGate).toBeNull();
    });
  });

  /**
   * The two logic paths #9899 added to `runPipelineFromPlan`: it clears the
   * confirmed-effect observation cache before building `ctx`, and it wires
   * `ctx.observeEntity` to fire `get_entity_details` and read the cache back.
   *
   * Both are asserted here against the REAL `engineObservation` module (not a
   * mock) — the same singleton the slice imports — because the guarantee is a
   * cross-run one: a stale snapshot left by an earlier or cancelled run must
   * never satisfy a fresh observation. Ctx is captured the same way the
   * stale-run guard captures callbacks: a fake runner that never settles, so
   * the run is paused exactly at "first step about to execute".
   */
  describe('confirmed-effect observation wiring (#9899)', () => {
    beforeEach(() => {
      clearEntityObservations();
    });
    afterEach(() => {
      clearEntityObservations();
    });

    async function startRunCapturingCtx(): Promise<{
      ctx: ExecutorContext;
      settle: (plan: OrchestratorPlan) => void;
      runPromise: Promise<void>;
    }> {
      const plan = makeMockPlan();
      store.getState().setPlan(plan);

      let capturedCtx!: ExecutorContext;
      let settle!: (plan: OrchestratorPlan) => void;
      let markCalled!: () => void;
      const called = new Promise<void>((resolve) => {
        markCalled = resolve;
      });
      const pending = new Promise<OrchestratorPlan>((resolve) => {
        settle = resolve;
      });
      vi.mocked(runPipeline).mockImplementationOnce(
        (_plan: unknown, _registry: unknown, ctx: ExecutorContext) => {
          capturedCtx = ctx;
          markCalled();
          return pending;
        },
      );

      const runPromise = store.getState().runPipelineFromPlan();
      // Resolves once `runPipeline` (the first step) is actually invoked, which
      // is AFTER the slice built ctx — and therefore after it cleared the cache.
      await called;
      return { ctx: capturedCtx, settle, runPromise };
    }

    it('clears a stale observation before the first step runs', async () => {
      // A prior (or cancelled) run left an observation for this id in the cache.
      recordEntityObservation({
        entityId: 'stale-entity',
        position: [9, 9, 9],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
      });
      expect(readEntityObservation('stale-entity')).toBeDefined();

      const { settle, runPromise } = await startRunCapturingCtx();

      // The first step has just been invoked; the slice must have wiped the
      // cache while building ctx, so the stale snapshot can no longer satisfy a
      // fresh observation. Deleting the `clearEntityObservations()` call, or
      // moving it after the runner starts, fails right here.
      expect(readEntityObservation('stale-entity')).toBeUndefined();

      settle(makeMockPlan());
      await runPromise;
    });

    it('wires observeEntity to fire get_entity_details and return the cached snapshot', async () => {
      const { ctx, settle, runPromise } = await startRunCapturingCtx();
      expect(ctx.observeEntity).toBeDefined();

      // The dispatcher the slice captured at run start (the mocked editorStore
      // returns one stable spy). Clear its history so the assertion below sees
      // only the call `observeEntity` makes.
      const dispatcher = vi.mocked(getCommandDispatcher)() as unknown as ReturnType<typeof vi.fn>;
      dispatcher.mockClear();

      // Seed AFTER the run started (the slice already cleared the cache), so the
      // read returns exactly what the engine's QUERY_ENTITY_DETAILS handler
      // would have recorded for this id.
      recordEntityObservation({
        entityId: 'observe-target',
        position: [1, 2, 3],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
      });
      const expected: ObservedEntity = {
        entityId: 'observe-target',
        transform: { position: [1, 2, 3], rotation: [0, 0, 0], scale: [1, 1, 1] },
      };

      const result = ctx.observeEntity!('observe-target');

      // Fires a fresh engine query for exactly the id it was asked about...
      expect(dispatcher).toHaveBeenCalledTimes(1);
      expect(dispatcher).toHaveBeenCalledWith('get_entity_details', {
        entityId: 'observe-target',
      });
      // ...and returns `readEntityObservation(id)`'s value (same reference).
      expect(result).toBe(readEntityObservation('observe-target'));
      expect(result).toEqual(expected);

      settle(makeMockPlan());
      await runPromise;
    });
  });

  /**
   * `setPlan` (and `startDecomposition`'s eventual `setPlan` call) must
   * tolerate the same sparse-array shapes `deriveStepStatuses` already
   * handles internally — this is coverage for that tolerance, not a
   * regression driver (PF-1229 finding #6c).
   */
  // The slice is one for the whole tab, and a plan is for one project.
  describe('a plan stays with its project (#10663)', () => {
    const state = () => store.getState();
    beforeEach(() => {
      _forgetProjectPlans();
      state().openOrchestratorProject('a');
    });
    afterEach(() => {
      _forgetProjectPlans();
      vi.stubGlobal('sessionStorage', undefined);
    });

    it('keeps a waiting plan out of another project, and has it again in its own', async () => {
      await state().startQuickStart('cats', '3d');
      const { currentPlan, tokenEstimate } = state();
      expect(currentPlan).not.toBeNull();

      state().openOrchestratorProject('b');
      expect(state()).toMatchObject({ orchestratorStatus: 'idle', currentPlan: null, tokenEstimate: null });
      await state().runPipelineFromPlan();
      expect(runPipeline).not.toHaveBeenCalled();

      state().openOrchestratorProject('a');
      expect(state()).toMatchObject({ orchestratorStatus: 'awaiting_approval', autoApproveGateIds: ['gate_plan'] });
      expect(state().currentPlan).toBe(currentPlan);
      expect(state().tokenEstimate).toBe(tokenEstimate);
      expect(mockFetch.mock.calls.filter(([url]) => url === '/api/game/decompose')).toHaveLength(1);
    });

    // The checkout is a page of its own, and coming back loads ours anew (#10270).
    const useStorage = (kept = new Map<string, string>()) => vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key),
    });

    it('has a plan that was refused for a low balance ready to build after a purchase, once, and in its own project', async () => {
      useStorage();
      await state().startQuickStart('cats', '3d');
      const plan = state().currentPlan!;
      store.setState({
        orchestratorError: INSUFFICIENT_TOKENS_MESSAGE, tokenEstimate: { ...plan.tokenEstimate, sufficientBalance: false }, savesWhenBuilt: true,
      });
      expect(keepPlanForCheckout()).toBeNull();
      state().openOrchestratorProject(null);
      expect(keepPlanForCheckout()).toBe('a');

      _forgetProjectPlans();
      store = createSliceStore(createOrchestratorSlice);
      state().openOrchestratorProject('b');
      expect(state()).toMatchObject({ orchestratorStatus: 'idle', currentPlan: null, planReturned: false });
      state().openOrchestratorProject('a');
      expect(state()).toMatchObject({
        orchestratorStatus: 'awaiting_approval', orchestratorError: null, autoApproveGateIds: ['gate_plan'], savesWhenBuilt: true, planReturned: true,
      });
      expect(state().currentPlan).toEqual(JSON.parse(JSON.stringify(plan)));
      expect(state().tokenEstimate?.sufficientBalance).toBe(true);
      expect(mockFetch.mock.calls.filter(([url]) => url === '/api/game/decompose')).toHaveLength(1);

      // Dropped by the person, it does not come back.
      state().resetOrchestrator();
      state().openOrchestratorProject('b');
      state().openOrchestratorProject('a');
      expect(state()).toMatchObject({ orchestratorStatus: 'idle', currentPlan: null });
    });

    it.each(['no storage', 'something else in it'])('goes on without the plan when there is %s', async (what) => {
      if (what === 'no storage') vi.stubGlobal('sessionStorage', { setItem: () => { throw new Error('full'); }, getItem: () => { throw new Error('denied'); } });
      else useStorage(new Map([['forge-plan-at-checkout', '{']]));
      state().openOrchestratorProject('b');
      expect(state()).toMatchObject({ orchestratorStatus: 'idle', currentPlan: null });
      await state().startQuickStart('cats', '3d');
      state().openOrchestratorProject('c');
      expect(keepPlanForCheckout()).toBe(what === 'no storage' ? null : 'b');
    });

    it.each(['while it is away', 'after it is back'] as const)('gives a design to its own project when it is ready %s', async (when) => {
      let answer!: (value: unknown) => void;
      mockFetch.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
      const design = state().startDecomposition('cats', '3d');
      state().openOrchestratorProject('b');
      expect(state().orchestratorStatus).toBe('idle');
      if (when === 'after it is back') {
        state().openOrchestratorProject('a');
        expect(state().orchestratorStatus).toBe('decomposing');
      }
      answer({ ok: true, json: async () => ({ gdd: makeMockGdd() }) });
      await design;
      if (when === 'while it is away') {
        expect(state()).toMatchObject({ orchestratorStatus: 'idle', currentPlan: null });
        state().openOrchestratorProject('a');
      }
      expect(state().orchestratorStatus).toBe('awaiting_approval');
      expect(state().currentPlan).not.toBeNull();
    });

    it('designs in two projects at once without mixing them up', async () => {
      const { buildPlan } = await import('@/lib/game-creation/planBuilder');
      vi.mocked(buildPlan).mockReturnValueOnce(makeMockPlan()).mockReturnValueOnce(makeMockPlan());
      let answer!: (value: unknown) => void;
      mockFetch.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
      const first = state().startDecomposition('cats', '3d');
      state().openOrchestratorProject('b');
      mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ gdd: makeMockGdd() }) });
      await state().startDecomposition('dogs', '3d');
      const planB = state().currentPlan;
      expect(planB).not.toBeNull();
      answer({ ok: true, json: async () => ({ gdd: makeMockGdd() }) });
      await first;
      expect(state().currentPlan).toBe(planB);
      state().openOrchestratorProject('a');
      const planA = state().currentPlan;
      expect(planA).not.toBeNull();
      expect(planA).not.toBe(planB);
      state().openOrchestratorProject('b');
      expect(state().currentPlan).toBe(planB);
    });

    // Opening the same project again loads its stored scene over what was built so far.
    it.each(['b', 'a'])('stops a running build when project %s is opened, lets nothing more of it through, and keeps its plan', async (next) => {
      const { getCommandDispatcher } = await import('@/stores/editorStore');
      const dispatcher = vi.fn();
      vi.mocked(getCommandDispatcher).mockReturnValueOnce(dispatcher);
      forgetBuiltScenes.mockClear();
      mockFetch.mockImplementation(async () => ({ ok: true, json: async () => ({ reservationId: 'r1' }) }));
      const plan = makeMockPlan();
      state().setPlan(plan);
      let finish!: () => void;
      let late: unknown[] = [];
      vi.mocked(runPipeline).mockImplementationOnce(async (running, _executors, ctx) => {
        running.steps[0].status = 'completed';
        const kept = ctx.getStore();
        ctx.sceneAdded?.('half');
        ctx.dispatchCommand('spawn_entity', {});
        await new Promise<void>((resolve) => { finish = resolve; });
        // What a step that waited for a picture does when it is there.
        late = [
          () => ctx.dispatchCommand('spawn_entity', {}),
          () => ctx.getStore(),
          () => (kept as unknown as { setProjectType: (type: string) => void }).setProjectType('2d'),
        ].map((call) => { try { call(); return 'went through'; } catch { return 'stopped'; } });
        return running;
      });
      const build = state().runPipelineFromPlan();
      await vi.waitFor(() => expect(runPipeline).toHaveBeenCalled());

      state().openOrchestratorProject(next);
      finish();
      await build;
      expect(late).toEqual(['stopped', 'stopped', 'stopped']);
      expect(dispatcher).toHaveBeenCalledTimes(1);
      // Everything that was held is given back, before anything else can be.
      expect(budgetCalls().filter(({ action }) => action === 'reserve')).toHaveLength(1);
      expect(budgetCalls().filter(({ action }) => action === 'release')).toEqual([expect.objectContaining({ reservationId: 'r1', actualUsed: 0 })]);
      expect(forgetBuiltScenes).toHaveBeenCalledExactlyOnceWith('a', ['half'], 'mine');

      if (next === 'b') {
        expect(state()).toMatchObject({ orchestratorStatus: 'idle', currentPlan: null, orchestratorError: null });
        state().openOrchestratorProject('a');
      }
      expect(state()).toMatchObject({ orchestratorStatus: 'awaiting_approval', orchestratorError: BUILD_LEFT_MESSAGE });
      // As it was designed, not as far as it had come.
      expect(state().currentPlan?.steps.map(({ status }) => status)).toEqual(['pending', 'pending', 'pending']);
      await state().runPipelineFromPlan();
      expect(runPipeline).toHaveBeenCalledTimes(2);
    });

    it('reserves nothing when the project is left right after "Build it"', async () => {
      state().setPlan(makeMockPlan());
      const build = state().runPipelineFromPlan();
      state().openOrchestratorProject('b');
      await build;
      expect(budgetCalls().filter(({ action }) => action === 'reserve')).toEqual([]);
      expect(state().orchestratorStatus).toBe('idle');
    });

    it('does not touch the project that is open now when it was left right after the reservation', async () => {
      const { useUserStore } = await import('@/stores/userStore');
      mockEditorState.setProjectType.mockClear();
      mockFetch.mockImplementation(async () => ({ ok: true, json: async () => ({ reservationId: 'r1' }) }));
      // The last thing the build waits for before its first step.
      const read = vi.mocked(useUserStore.getState).getMockImplementation();
      vi.mocked(useUserStore.getState).mockImplementation(() => {
        state().openOrchestratorProject('b');
        return read!();
      });
      state().setPlan(makeMockPlan());
      await state().runPipelineFromPlan();
      vi.mocked(useUserStore.getState).mockImplementation(read!);
      expect(mockEditorState.setProjectType).not.toHaveBeenCalled();
      expect(runPipeline).not.toHaveBeenCalled();
      expect(budgetCalls().find(({ action }) => action === 'release')).toMatchObject({ reservationId: 'r1', actualUsed: 0 });
    });

    it('tells a planning that failed while the person was away', async () => {
      let answer!: (value: unknown) => void;
      mockFetch.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
      const design = state().startDecomposition('cats', '3d');
      state().openOrchestratorProject(null);
      answer({ ok: false, status: 500, json: async () => ({ message: 'No answer.' }) });
      await design;
      expect(state()).toMatchObject({ orchestratorStatus: 'idle', orchestratorError: null, planReturned: false });
      state().openOrchestratorProject('a');
      expect(state()).toMatchObject({ orchestratorStatus: 'failed', orchestratorError: 'No answer.', planReturned: true });
    });

    it.each(['cancelPipeline', 'resetOrchestrator'] as const)('saves no later game unasked after %s', (end) => {
      state().setSavesWhenBuilt(true);
      state()[end]();
      expect(state().savesWhenBuilt).toBe(false);
    });

    it('does not carry a finished or failed game along', () => {
      state().setPlan(makeMockPlan());
      state().setOrchestratorStatus('completed');
      state().openOrchestratorProject('b');
      state().openOrchestratorProject('a');
      expect(state()).toMatchObject({ orchestratorStatus: 'idle', currentPlan: null });
    });
  });

  describe('setPlan with a sparse steps array', () => {
    it('derives stepStatuses only for the real slots, tolerating an array hole', () => {
      const plan = makeMockPlan();
      const sparseSteps = Array.from({ length: 3 }) as PlanStep[];
      sparseSteps[0] = plan.steps[0];
      sparseSteps[2] = plan.steps[2];
      // sparseSteps[1] stays an actual elided array hole, not a stored null.

      expect(() => store.getState().setPlan({ ...plan, steps: sparseSteps })).not.toThrow();
      expect(store.getState().stepStatuses).toEqual({
        step_0: 'pending',
        step_2: 'pending',
      });
    });

    it('derives stepStatuses only for the real slots, tolerating an explicit null slot', () => {
      const plan = makeMockPlan();
      const sparseSteps: PlanStep[] = [
        plan.steps[0],
        null as unknown as PlanStep,
        plan.steps[2],
      ];

      expect(() => store.getState().setPlan({ ...plan, steps: sparseSteps })).not.toThrow();
      expect(store.getState().stepStatuses).toEqual({
        step_0: 'pending',
        step_2: 'pending',
      });
    });
  });

  describe('step warnings', () => {
    /**
     * A step that could only do part of its job reports that on its OUTPUT and
     * still returns `success: true`. `onStepComplete` used to read `result.success`
     * and discard the rest, so every one of those notes was computed and thrown
     * away — the same "value with no consumer" defect the notes exist to warn
     * about (PF-1125).
     */
    async function runWithStepResults(
      results: Array<[string, ExecutorResult]>,
      planOverride?: OrchestratorPlan,
    ): Promise<void> {
      const plan = planOverride ?? makeMockPlan();
      // step_1 is the camera step here so the recorded executor is the one whose
      // label the panel shows next to the note.
      plan.steps[1] = { ...plan.steps[1], executor: 'camera_setup' };
      store.getState().setPlan(plan);

      const { runPipeline } = await import('@/lib/game-creation/pipelineRunner');
      (runPipeline as ReturnType<typeof vi.fn>).mockImplementationOnce(
        async (
          _plan: unknown,
          _registry: unknown,
          _ctx: unknown,
          callbacks: PipelineCallbacks,
        ) => {
          for (const [stepId, result] of results) {
            // The real runner writes the step's status onto the plan BEFORE it
            // fires the callback, and the store re-reads the plan once the run
            // settles (the plan is where every 'skipped' lives) — so a fake
            // runner that only fires callbacks would leave the plan saying
            // 'pending' and the re-read would rewind what the callback set.
            const step = plan.steps.find((s) => s.id === stepId);
            if (step) step.status = result.success ? 'completed' : 'failed';
            callbacks.onStepComplete?.(stepId, result);
          }
          return plan;
        },
      );

      await store.getState().runPipelineFromPlan();
    }

    it('records a partially-applied step against its executor', async () => {
      await runWithStepResults([
        [
          'step_1',
          {
            success: true,
            output: {
              cameraMode: 'sideScroller',
              applied: true,
              warning: 'Camera set to sideScroller but nothing was given for it to follow — it will not move.',
            },
          },
        ],
      ]);

      expect(store.getState().orchestratorWarnings).toEqual([
        {
          stepId: 'step_1',
          executor: 'camera_setup',
          message: 'Camera set to sideScroller but nothing was given for it to follow — it will not move.',
        },
      ]);
      // The step succeeded and the run finished — a note is not a failure.
      expect(store.getState().stepStatuses['step_1']).toBe('completed');
      expect(store.getState().orchestratorError).toBeNull();
    });

    it('reads the plural `warnings` array too', async () => {
      // `verifyExecutor` reports a list, `cameraSetupExecutor` a single string.
      // Both spellings are already in the tree; neither reached the user.
      await runWithStepResults([
        ['step_1', { success: true, output: { warnings: ['Scene has no entities', 'No camera entity found in scene'] } }],
      ]);

      expect(store.getState().orchestratorWarnings.map((w) => w.message)).toEqual([
        'Scene has no entities',
        'No camera entity found in scene',
      ]);
    });

    it('accumulates across steps rather than overwriting', async () => {
      await runWithStepResults([
        ['step_1', { success: true, output: { warning: 'first note' } }],
        ['step_2', { success: true, output: { warning: 'second note' } }],
      ]);

      expect(store.getState().orchestratorWarnings).toEqual([
        { stepId: 'step_1', executor: 'camera_setup', message: 'first note' },
        { stepId: 'step_2', executor: 'entity_setup', message: 'second note' },
      ]);
    });

    it('stays empty when every step applied cleanly', async () => {
      await runWithStepResults([
        ['step_1', { success: true, output: { cameraMode: 'sideScroller', applied: true } }],
        ['step_2', { success: true }],
      ]);

      expect(store.getState().orchestratorWarnings).toEqual([]);
    });

    it('drops the previous run notes when the plan is run again', async () => {
      await runWithStepResults([['step_1', { success: true, output: { warning: 'stale note' } }]]);
      expect(store.getState().orchestratorWarnings).toHaveLength(1);

      // Same plan, second attempt: showing the first attempt's notes would tell
      // the user a problem persists after they fixed it.
      await runWithStepResults([['step_2', { success: true, output: { warning: 'fresh note' } }]]);

      expect(store.getState().orchestratorWarnings.map((w) => w.message)).toEqual(['fresh note']);
    });

    /**
     * `plan.warnings` (plan-level, e.g. "no win condition detected") is a
     * separate source from a step's own output.warning/output.warnings: the
     * finally block folds `currentPlan.warnings` in as bare `{ message }`
     * entries with no `stepId`/`executor`, because they are not about any one
     * step (PF-1229 finding #6b). Asserted with `toEqual` on the full array,
     * not a length check, so an entry accidentally carrying a stray stepId
     * or executor field would fail this.
     */
    it('folds plan-level warnings as bare messages with no stepId or executor', async () => {
      const plan = makeMockPlan();
      plan.warnings = ['No win condition detected — the game cannot be completed.'];
      store.getState().setPlan(plan);

      const { runPipeline } = await import('@/lib/game-creation/pipelineRunner');
      (runPipeline as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => plan);

      await store.getState().runPipelineFromPlan();

      expect(store.getState().orchestratorWarnings).toEqual([
        { message: 'No win condition detected — the game cannot be completed.' },
      ]);
    });

    /**
     * Same clear-on-run-start mechanism that Finding #3 fixed for step-level
     * warnings (`orchestratorWarnings: []` at the top of `runPipelineFromPlan`)
     * also has to hold for plan-level `.warnings` specifically — a re-run of a
     * plan whose own warnings array is unchanged must not accumulate a second
     * copy (PF-1229 finding #6d).
     */
    it('does not duplicate plan-level warnings across a re-run of the same plan', async () => {
      const plan = makeMockPlan();
      plan.warnings = ['No win condition detected — the game cannot be completed.'];
      store.getState().setPlan(plan);

      const { runPipeline } = await import('@/lib/game-creation/pipelineRunner');
      // One implementation per run — a persistent `mockImplementation` here
      // would outlive this test (see the `beforeEach` note).
      (runPipeline as ReturnType<typeof vi.fn>)
        .mockImplementationOnce(async () => plan)
        .mockImplementationOnce(async () => plan);

      await store.getState().runPipelineFromPlan();
      await store.getState().runPipelineFromPlan();

      // Both runs ran: the in-flight guard let go after the first settled.
      expect(runPipeline).toHaveBeenCalledTimes(2);
      expect(store.getState().orchestratorWarnings).toEqual([
        { message: 'No win condition detected — the game cannot be completed.' },
      ]);
    });
  });

  describe('skipped step status reaches the panel', () => {
    /**
     * The runner writes 'skipped' straight onto the plan's step objects with
     * NO callback — a required step whose dependency failed, the cascade
     * after a failure or cancel, or an optional step that exhausted its
     * retries. `onStepComplete` never fires for it, so the finally block's
     * re-read via `deriveStepStatuses(currentPlan)` is the ONLY path that can
     * ever surface it; `updateStepStatus` alone would leave it stuck on
     * whatever `setPlan` originally seeded (PF-1229 finding #6a).
     */
    it('reaches stepStatuses for a step the runner skipped with no callback', async () => {
      const plan = makeMockPlan();
      store.getState().setPlan(plan);
      expect(store.getState().stepStatuses.step_2).toBe('pending');

      const { runPipeline } = await import('@/lib/game-creation/pipelineRunner');
      (runPipeline as ReturnType<typeof vi.fn>).mockImplementationOnce(
        async (
          _plan: unknown,
          _registry: unknown,
          _ctx: unknown,
          callbacks: PipelineCallbacks,
        ) => {
          const step0 = plan.steps.find((s) => s && s.id === 'step_0');
          if (step0) step0.status = 'failed';
          const step2 = plan.steps.find((s) => s && s.id === 'step_2');
          if (step2) step2.status = 'skipped';
          callbacks.onStepComplete?.('step_0', { success: false });
          return plan;
        },
      );

      await store.getState().runPipelineFromPlan();

      expect(store.getState().stepStatuses.step_2).toBe('skipped');
    });

    it('reaches stepStatuses even when the run throws before settling normally', async () => {
      const plan = makeMockPlan();
      store.getState().setPlan(plan);

      const { runPipeline } = await import('@/lib/game-creation/pipelineRunner');
      (runPipeline as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
        const step2 = plan.steps.find((s) => s && s.id === 'step_2');
        if (step2) step2.status = 'skipped';
        throw new Error('pipeline exploded');
      });

      await store.getState().runPipelineFromPlan();

      // The finally block runs regardless of the catch above it.
      expect(store.getState().stepStatuses.step_2).toBe('skipped');
      expect(store.getState().orchestratorStatus).toBe('failed');
    });
  });

  /**
   * #6831 review: the build's token reservation is `deductTokens`, a real
   * deduction refunded only by an explicit release. It is taken when the
   * build starts, never while a plan waits for the user's answer.
   */
  describe('build-time token reservation (#6831)', () => {
    beforeEach(() => {
      mockEditorState.setProjectType.mockClear();
    });

    it('reserves the plan\'s high-variance total before the first engine command', async () => {
      const order: string[] = [];
      mockFetch.mockImplementation((url: string, opts?: { body?: unknown }) => {
        const body = typeof opts?.body === 'string' ? JSON.parse(opts.body) : {};
        if (body.action === 'reserve') order.push('reserve');
        return defaultFetch(url, opts);
      });
      vi.mocked(runPipeline).mockImplementationOnce(async (running) => {
        order.push('engine');
        return running;
      });
      const plan = makeMockPlan();
      store.getState().setPlan(plan);

      await store.getState().runPipelineFromPlan();

      expect(order.slice(0, 2)).toEqual(['reserve', 'engine']);
      expect(budgetCalls()[0]).toEqual({ action: 'reserve', estimatedTotal: plan.tokenEstimate.totalVarianceHigh });
      expect(store.getState().reservationId).toBe('res-default');
    });

    it('returns the plan to the review with the server\'s reason, touching nothing, when the reservation is refused', async () => {
      mockFetch.mockResolvedValueOnce({ ok: false, status: 402, json: async () => ({ error: 'insufficient_tokens' }) });
      store.getState().setPlan(makeMockPlan());

      await store.getState().runPipelineFromPlan();

      expect(store.getState().orchestratorStatus).toBe('awaiting_approval');
      expect(store.getState().orchestratorError).toBe(INSUFFICIENT_TOKENS_MESSAGE);
      expect(Object.values(store.getState().stepStatuses).every((st) => st === 'pending')).toBe(true);

      expect(store.getState().reservationId).toBeNull();
      expect(mockEditorState.setProjectType).not.toHaveBeenCalled();
      expect(runPipeline).not.toHaveBeenCalled();
    });

    // Each documented refusal, with the body its producer really sends
    // (lesson #14: a mock body the server never sends pins a wrong contract).
    // The machine codes in `error` must never reach the user.
    const BANNED = 'This account has been suspended. If you believe this is a mistake, contact support@spawnforge.ai to appeal.';
    const NOT_SYNCABLE =
      'Your account is missing information we need (usually an email address). Add a verified email to your account and sign in again.';
    it.each([
      // api/game/pipeline/route.ts, the schema branch.
      ['400 validation_error', 400, { error: 'validation_error', details: ['estimatedTotal: Number must be greater than 0'] }, PLAN_REJECTED_MESSAGE],
      // The same route's JSON-parse branch.
      ['400 unparseable body', 400, { error: 'validation_error', details: ['Invalid JSON body'] }, PLAN_REJECTED_MESSAGE],
      // lib/auth/api-auth.ts unauthorized().
      ['401 Unauthorized', 401, { error: 'Unauthorized', reason: 'NO_SESSION' }, SIGNED_OUT_MESSAGE],
      // api-auth.ts bannedResponse(): the readable message carries the appeal contact.
      ['403 ACCOUNT_BANNED', 403, { error: 'ACCOUNT_BANNED', message: BANNED }, BANNED],
      ['403 with no message', 403, { error: 'Forbidden' }, ACCOUNT_BLOCKED_MESSAGE],
      // api-auth.ts, a Clerk user with no email: pre-deduction, and retrying never clears it.
      ['422 ACCOUNT_NOT_SYNCABLE', 422, { error: 'ACCOUNT_NOT_SYNCABLE', message: NOT_SYNCABLE }, NOT_SYNCABLE],
      // lib/rateLimit.ts rateLimitResponse(): the wait is in the sentence.
      ['429 with its wait', 429, { error: 'Too many requests. Try again in 42 seconds.' }, 'Too many requests. Try again in 42 seconds.'],
      ['429 with an unreadable body', 429, null, RATE_LIMITED_MESSAGE],
    ])('returns the plan to the review with a readable reason for a %s refusal', async (_case, status, body, shown) => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status,
        json: async () => {
          if (body === null) throw new SyntaxError('Unexpected token <');
          return body;
        },
      });
      store.getState().setPlan(makeMockPlan());

      await store.getState().runPipelineFromPlan();

      expect(store.getState().orchestratorStatus).toBe('awaiting_approval');
      expect(store.getState().orchestratorError).toBe(shown);
      expect(Object.values(store.getState().stepStatuses).every((st) => st === 'pending')).toBe(true);
      expect(store.getState().reservationId).toBeNull();
      expect(runPipeline).not.toHaveBeenCalled();
      // A refusal is an answer, not an incident.
      expect(captureException).not.toHaveBeenCalled();
    });

    // A build with an undefined reservation would run and never be refunded.
    // Only a documented refusal (400/401/402/403/422/429) proves nothing was
    // deducted. A 5xx, any other status, an unreadable 2xx, or no reply leaves
    // the hold's fate unknown: the run must not claim nothing was spent, nor
    // sit on the review inviting a second hold.
    it.each([
      ['a 2xx reply with no id', () => mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ reservationId: '' }) })],
      ['a 2xx reply that is not JSON', () =>
        mockFetch.mockResolvedValueOnce({ ok: true, json: async () => { throw new SyntaxError('Unexpected token <'); } })],
      ['no reply (network)', () => mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))],
      // A 5xx can follow a committed deduction: deductTokens commits and then
      // reads the balance, and the egress guard or a gateway can fail after.
      ['a 500 with a JSON body', () =>
        mockFetch.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({ error: 'Internal server error' }) })],
      ['a 504 with an HTML body', () =>
        mockFetch.mockResolvedValueOnce({ ok: false, status: 504, json: async () => { throw new SyntaxError('Unexpected token <'); } })],
      // Pre-deduction, but it shares its status with a gateway 503 that is not.
      ['a 503 SERVICE_DEGRADED', () =>
        mockFetch.mockResolvedValueOnce({
          ok: false,
          status: 503,
          json: async () => ({ error: 'SERVICE_DEGRADED', message: 'User sync temporarily unavailable. Please retry.' }),
        })],
      // 4xx statuses nobody documented for this route: not a proven refusal.
      ['an unlisted 404', () =>
        mockFetch.mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({ error: 'Not found' }) })],
      ['an unlisted 413', () =>
        mockFetch.mockResolvedValueOnce({ ok: false, status: 413, json: async () => ({ error: 'Payload too large' }) })],
    ])('reports an unconfirmed outcome, not a clean refusal, for %s', async (_case, arrange) => {
      arrange();
      store.getState().setPlan(makeMockPlan());

      await store.getState().runPipelineFromPlan();

      expect(store.getState().orchestratorStatus).toBe('failed');
      expect(store.getState().orchestratorError).toBe(RESERVATION_UNCONFIRMED_MESSAGE);
      // Only the server's ledger can say whether tokens moved, so it is reported.
      expect(captureException).toHaveBeenCalledTimes(1);
      expect(captureException).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({ extra: expect.objectContaining({ context: 'orchestrator.reserveUnconfirmed' }) }),
      );
      expect(mockEditorState.setProjectType).not.toHaveBeenCalled();
      expect(runPipeline).not.toHaveBeenCalled();
    });

    // The in-flight guard must let go on every exit, or the plan can never
    // be built again after a refusal.
    it('builds the same plan on retry after a refused reservation', async () => {
      mockFetch.mockResolvedValueOnce({ ok: false, status: 402, json: async () => ({ error: 'insufficient_tokens' }) });
      const plan = makeMockPlan();
      store.getState().setPlan(plan);
      await store.getState().runPipelineFromPlan();
      expect(store.getState().orchestratorStatus).toBe('awaiting_approval');

      await store.getState().runPipelineFromPlan();

      expect(budgetCalls().filter((c) => c.action === 'reserve')).toHaveLength(2);
      expect(runPipeline).toHaveBeenCalledOnce();
      // The refusal's reason must not outlive the attempt it belonged to.
      expect(store.getState().orchestratorError).toBeNull();
    });

    it('does not report an earlier refusal as the reason a later run failed', async () => {
      mockFetch.mockResolvedValueOnce({ ok: false, status: 402, json: async () => ({ error: 'insufficient_tokens' }) });
      const plan = makeMockPlan();
      store.getState().setPlan(plan);
      await store.getState().runPipelineFromPlan();
      expect(store.getState().orchestratorError).toBe(INSUFFICIENT_TOKENS_MESSAGE);

      // The retry reserves, runs, and a step fails the way the runner reports
      // it: status only, no error message.
      vi.mocked(runPipeline).mockImplementationOnce(async (_plan, _registry, _ctx, callbacks) => {
        callbacks?.onPlanStatusChange?.('failed');
        return plan;
      });
      await store.getState().runPipelineFromPlan();

      expect(store.getState().orchestratorStatus).toBe('failed');
      expect(store.getState().orchestratorError).toBeNull();
    });

    // Everything between the reservation and the run is inside the try whose
    // finally releases it: a throw there must not keep the tokens.
    it('releases the reservation and fails when setup after it throws', async () => {
      const { getCommandBatchDispatcher } = await import('@/stores/editorStore');
      vi.mocked(getCommandBatchDispatcher).mockImplementationOnce(() => { throw new Error('no batches'); });
      store.getState().setPlan(makeMockPlan());

      await store.getState().runPipelineFromPlan();

      expect(store.getState().orchestratorStatus).toBe('failed');
      expect(store.getState().orchestratorError).toBe('no batches');
      expect(budgetCalls()).toContainEqual({ action: 'release', reservationId: 'res-default', actualUsed: 0 });
      expect(runPipeline).not.toHaveBeenCalled();
    });

    it('reserves nothing for a plan with nothing to reserve', async () => {
      const plan = makeMockPlan();
      plan.tokenEstimate.totalVarianceHigh = 0;
      store.getState().setPlan(plan);

      await store.getState().runPipelineFromPlan();

      expect(budgetCalls().filter((c) => c.action === 'reserve')).toEqual([]);
      expect(runPipeline).toHaveBeenCalledOnce();
    });

    /**
     * Modelled on REAL fetch (lesson #14): the server deducts as soon as the
     * request arrives, and an aborted fetch rejects and discards the reply,
     * reservation id and all. So a reserve POST that carried the run's abort
     * signal could never be refunded after a cancel. This mock rejects on
     * abort exactly as fetch does, so passing the signal fails this test.
     */
    it('releases the reservation when the user cancels while it is in flight', async () => {
      let deducted = false;
      let answer!: () => void;
      mockFetch.mockImplementationOnce((_url: string, opts?: { signal?: AbortSignal }) => {
        deducted = true; // the route has committed `deductTokens`
        return new Promise((resolve, reject) => {
          opts?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
          answer = () =>
            resolve({ ok: true, json: async () => ({ reservationId: 'res-inflight', remaining: { total: 1 } }) });
        });
      });
      store.getState().setPlan(makeMockPlan());

      const run = store.getState().runPipelineFromPlan();
      await vi.waitFor(() => expect(deducted).toBe(true));
      store.getState().cancelPipeline();
      answer();
      await run;

      expect(store.getState().orchestratorStatus).toBe('cancelled');
      expect(budgetCalls()).toContainEqual({ action: 'release', reservationId: 'res-inflight', actualUsed: 0 });
      expect(runPipeline).not.toHaveBeenCalled();
      expect(mockEditorState.setProjectType).not.toHaveBeenCalled();

      // That exit let go of the in-flight guard: the same plan can be built.
      await store.getState().runPipelineFromPlan();
      expect(runPipeline).toHaveBeenCalledOnce();
    });

    it('releases a reservation that lands after the user cancelled', async () => {
      let answer!: () => void;
      mockFetch.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = () =>
              resolve({ ok: true, json: async () => ({ reservationId: 'res-late', remaining: { total: 1 } }) });
          }),
      );
      store.getState().setPlan(makeMockPlan());

      const run = store.getState().runPipelineFromPlan();
      await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
      store.getState().cancelPipeline();
      answer();
      await run;

      expect(runPipeline).not.toHaveBeenCalled();
      expect(budgetCalls()).toContainEqual({ action: 'release', reservationId: 'res-late', actualUsed: 0 });
    });

    /**
     * `resetOrchestrator` does NOT release by itself: it nulls the store's
     * `reservationId` and unparks the run, and the run's own `finally` releases
     * the id it captured. Before that fix a reset nulled the id with the run
     * still parked at a gate, so nothing ever refunded the hold. These three
     * pin every place a reset can land relative to the reservation.
     */
    it('releases the held reservation exactly once when the user resets a run parked at a gate', async () => {
      const plan = makeMockPlan();
      store.getState().setPlan(plan);
      let markParked!: () => void;
      const parked = new Promise<void>((resolve) => {
        markParked = resolve;
      });
      vi.mocked(runPipeline).mockImplementationOnce(
        async (_plan: unknown, _registry: unknown, _ctx: unknown, callbacks?: PipelineCallbacks) => {
          const onGateReached = callbacks?.onGateReached;
          if (!onGateReached) throw new Error('runPipeline was given no onGateReached callback');
          const gatePromise = onGateReached(plan.approvalGates[0]);
          markParked();
          await gatePromise;
          return plan;
        },
      );

      const run = store.getState().runPipelineFromPlan();
      await parked;
      expect(store.getState().reservationId).toBe('res-default');
      expect(budgetCalls().filter((c) => c.action === 'release')).toEqual([]);

      store.getState().resetOrchestrator();
      expect(store.getState().reservationId).toBeNull();

      await run;
      expect(budgetCalls().filter((c) => c.action === 'release')).toEqual([
        { action: 'release', reservationId: 'res-default', actualUsed: 0 },
      ]);
    });

    it('releases a reservation that lands after the user reset', async () => {
      let answer!: () => void;
      mockFetch.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = () =>
              resolve({ ok: true, json: async () => ({ reservationId: 'res-late-reset', remaining: { total: 1 } }) });
          }),
      );
      store.getState().setPlan(makeMockPlan());

      const run = store.getState().runPipelineFromPlan();
      await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
      store.getState().resetOrchestrator();
      answer();
      await run;

      expect(runPipeline).not.toHaveBeenCalled();
      expect(mockEditorState.setProjectType).not.toHaveBeenCalled();
      expect(store.getState().orchestratorStatus).toBe('idle');
      expect(store.getState().reservationId).toBeNull();
      expect(budgetCalls().filter((c) => c.action === 'release')).toEqual([
        { action: 'release', reservationId: 'res-late-reset', actualUsed: 0 },
      ]);
    });

    it('releases nothing when a plan is reset before it was ever built', () => {
      store.getState().setPlan(makeMockPlan());

      store.getState().resetOrchestrator();

      expect(store.getState().currentPlan).toBeNull();
      expect(budgetCalls()).toEqual([]);
    });

    it('starts one run when the build is started twice before the first gets going', async () => {
      store.getState().setPlan(makeMockPlan());

      await Promise.all([
        store.getState().runPipelineFromPlan(),
        store.getState().runPipelineFromPlan(),
      ]);

      expect(budgetCalls().filter((c) => c.action === 'reserve')).toHaveLength(1);
      expect(runPipeline).toHaveBeenCalledOnce();
    });

    it('releases the reservation in full when the user cancels a running build', async () => {
      let finish!: () => void;
      vi.mocked(runPipeline).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(makeMockPlan());
          }),
      );
      store.getState().setPlan(makeMockPlan());

      const run = store.getState().runPipelineFromPlan();
      await vi.waitFor(() => expect(runPipeline).toHaveBeenCalledOnce());
      store.getState().cancelPipeline();

      expect(budgetCalls()).toContainEqual({ action: 'release', reservationId: 'res-default', actualUsed: 0 });
      expect(store.getState().reservationId).toBeNull();
      finish();
      await run;
    });
  });

  /**
   * The quick-start entry point ("Make me a game").
   *
   * It designs the game and STOPS at 'awaiting_approval' (#6831, owner
   * decision "confirm cost first"): the quick-start dialog shows the plan and
   * its token estimate, and only its "Build it" calls `runPipelineFromPlan`.
   * That one confirmation answers `gate_plan`, which stays auto-approved so the
   * user is not asked twice (the original PF-1215 break). Do not "restore" an
   * auto-run here: it would spend build tokens before the user saw the cost.
   */
  describe('startQuickStart', () => {
    /**
     * Answers the decompose call. Designing is all a quick start does now; the
     * build's reservation and release are answered by `defaultFetch` when a
     * test goes on to run the plan.
     */
    function mockDecomposeOk(): void {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ gdd: makeMockGdd() }),
      });
    }

    /**
     * Owner decision on #6831: confirm the cost first. A quick start designs the
     * game and STOPS with the plan and its estimate on the store; nothing that
     * spends build tokens runs until the dialog's "Build it" calls
     * `runPipelineFromPlan`.
     */
    it('stops at awaiting_approval with the plan and its cost, running nothing', async () => {
      mockDecomposeOk();
      const { runPipeline } = await import('@/lib/game-creation/pipelineRunner');
      (runPipeline as ReturnType<typeof vi.fn>).mockClear();

      await store.getState().startQuickStart('Platformer: a jungle level', '3d');

      const after = store.getState();
      expect(after.orchestratorStatus).toBe('awaiting_approval');
      expect(after.currentPlan).not.toBeNull();
      expect(after.tokenEstimate).toEqual(after.currentPlan?.tokenEstimate);
      expect(after.pendingGate).toBeNull();
      // Nothing reserved: the build's tokens are taken only on "Build it".
      expect(after.reservationId).toBeNull();
      expect(budgetCalls()).toEqual([]);
      expect(runPipeline).not.toHaveBeenCalled();
    });

    it('treats the confirmed build as the answer to gate_plan: the run asks nothing more', async () => {
      mockDecomposeOk();
      await store.getState().startQuickStart('Platformer: a jungle level', '3d');
      const plan = store.getState().currentPlan;
      if (!plan) throw new Error('startQuickStart produced no plan');
      const planGate = plan.approvalGates.find((g) => g.id === 'gate_plan');
      if (!planGate) throw new Error('planBuilder planned no gate_plan');

      const { runPipeline } = await import('@/lib/game-creation/pipelineRunner');
      let decision: 'approved' | 'rejected' | undefined;
      (runPipeline as ReturnType<typeof vi.fn>).mockImplementationOnce(
        async (
          _plan: unknown,
          _registry: unknown,
          _ctx: unknown,
          callbacks: PipelineCallbacks,
        ) => {
          const onGateReached = callbacks.onGateReached;
          if (!onGateReached) {
            throw new Error('runPipeline was given no onGateReached callback');
          }
          decision = await onGateReached(planGate);
          return plan;
        },
      );

      await store.getState().runPipelineFromPlan();

      expect(runPipeline).toHaveBeenCalledOnce();
      expect(decision).toBe('approved');
      // Auto-approved gates never become a pending gate the user must answer.
      expect(store.getState().pendingGate).toBeNull();
    });

    it('opts the run into auto-approving gate_plan and nothing else', async () => {
      mockDecomposeOk();

      await store.getState().startQuickStart('Platformer: a jungle level', '3d');

      expect(Array.from(store.getState().autoApproveGateIds)).toEqual(['gate_plan']);
    });

    it('does not run the pipeline when decomposition fails', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        json: async () => ({ error: 'Decomposition exploded' }),
      });
      const { runPipeline } = await import('@/lib/game-creation/pipelineRunner');
      (runPipeline as ReturnType<typeof vi.fn>).mockClear();

      await store.getState().startQuickStart('Platformer: a jungle level', '3d');

      expect(store.getState().orchestratorStatus).toBe('failed');
      expect(runPipeline).not.toHaveBeenCalled();
    });

    it('reports it owned the run when it started one', async () => {
      mockDecomposeOk();

      await expect(
        store.getState().startQuickStart('Platformer: a jungle level', '3d'),
      ).resolves.toBe(true);
    });

    /**
     * The dialog can be closed mid-run and reopened, so "Build it" is reachable
     * while a run is live. `startDecomposition` clears `currentPlan`,
     * `stepStatuses`, `pendingGate` and `autoApproveGateIds` on entry and
     * replaces the abort controller, so a second start does not race the first —
     * it orphans it, and `cancelPipeline` can then only reach the second run.
     */
    describe.each([
      ['decomposing'],
      ['planning'],
      ['awaiting_approval'],
      ['executing'],
    ] as const)('while a run is %s', (liveStatus) => {
      it('refuses to start a second run and leaves the first run untouched', async () => {
        const plan = makeMockPlan();
        const gate: ApprovalGate = {
          id: 'gate_assets',
          label: 'Generate assets?',
          description: 'These cost tokens.',
          afterStepId: 'step_0',
          status: 'pending',
          displayData: {},
        };
        store.setState({
          orchestratorStatus: liveStatus,
          currentPlan: plan,
          stepStatuses: { step_0: 'completed' },
          pendingGate: gate,
          autoApproveGateIds: ['gate_plan'],
          reservationId: 'res-first',
        });

        const { runPipeline } = await import('@/lib/game-creation/pipelineRunner');
        (runPipeline as ReturnType<typeof vi.fn>).mockClear();
        mockFetch.mockClear();

        const started = await store
          .getState()
          .startQuickStart('Shooter: a second run', '3d');

        expect(started).toBe(false);
        expect(mockFetch).not.toHaveBeenCalled();
        expect(runPipeline).not.toHaveBeenCalled();

        // Every field `startDecomposition`'s opening set() would have cleared.
        const after = store.getState();
        expect(after.orchestratorStatus).toBe(liveStatus);
        expect(after.currentPlan).toBe(plan);
        expect(after.stepStatuses).toEqual({ step_0: 'completed' });
        expect(after.pendingGate).toBe(gate);
        expect(Array.from(after.autoApproveGateIds)).toEqual(['gate_plan']);
        expect(after.reservationId).toBe('res-first');
      });
    });

    it.each([['completed'], ['failed'], ['cancelled']] as const)(
      'starts a fresh run after a previous one finished (%s)',
      async (finishedStatus) => {
        mockDecomposeOk();
        store.setState({ orchestratorStatus: finishedStatus });

        const started = await store
          .getState()
          .startQuickStart('Platformer: a jungle level', '3d');

        expect(started).toBe(true);
        expect(store.getState().currentPlan).not.toBeNull();
      },
    );
  });

  describe('isOrchestratorRunLive', () => {
    it.each([['decomposing'], ['planning'], ['awaiting_approval'], ['executing']] as const)(
      'reports %s as live',
      (status) => {
        expect(isOrchestratorRunLive(status)).toBe(true);
      },
    );

    it.each([['idle'], ['completed'], ['failed'], ['cancelled']] as const)(
      'reports %s as restartable',
      (status) => {
        expect(isOrchestratorRunLive(status)).toBe(false);
      },
    );
  });

  describe('gate auto-approval', () => {
    /**
     * Drives the real `onGateReached` callback the slice hands to `runPipeline`,
     * which is the only place the auto-approve decision is made.
     */
    async function reachGate(
      gateId: string,
    ): Promise<{ decision: Promise<'approved' | 'rejected'> }> {
      const plan = makeMockPlan();
      store.getState().setPlan(plan);

      const gate: ApprovalGate = {
        id: gateId,
        label: 'Review',
        description: '',
        afterStepId: 'step_0',
        status: 'pending',
        displayData: {},
      };

      let decision!: Promise<'approved' | 'rejected'>;
      const { runPipeline } = await import('@/lib/game-creation/pipelineRunner');
      (runPipeline as ReturnType<typeof vi.fn>).mockImplementationOnce(
        async (
          _plan: unknown,
          _registry: unknown,
          _ctx: unknown,
          callbacks: PipelineCallbacks,
        ) => {
          decision = callbacks.onGateReached!(gate);
          return plan;
        },
      );

      await store.getState().runPipelineFromPlan();
      return { decision };
    }

    it('approves a listed gate without ever setting a pendingGate', async () => {
      store.setState({ autoApproveGateIds: ['gate_plan'] });

      const { decision } = await reachGate('gate_plan');

      await expect(decision).resolves.toBe('approved');
      // No confirmation is rendered and the run never leaves 'executing', so
      // there is nothing for the user to click and nothing to be stranded on.
      expect(store.getState().pendingGate).toBeNull();
      expect(store.getState().orchestratorStatus).toBe('executing');
      // Nothing dangling for cancelPipeline to reject.
      expect(_getGateResolver()).toBeNull();
    });

    it('still asks for gate_assets — it gates real token spend', async () => {
      store.setState({ autoApproveGateIds: ['gate_plan'] });

      await reachGate('gate_assets');

      expect(store.getState().pendingGate?.id).toBe('gate_assets');
      expect(store.getState().orchestratorStatus).toBe('awaiting_approval');
      expect(_getGateResolver()).not.toBeNull();

      store.getState().resolveGate('approved');
    });

    it('still asks for gate_final — it gates the finished result', async () => {
      store.setState({ autoApproveGateIds: ['gate_plan'] });

      await reachGate('gate_final');

      expect(store.getState().pendingGate?.id).toBe('gate_final');
      expect(store.getState().orchestratorStatus).toBe('awaiting_approval');

      store.getState().resolveGate('approved');
    });

    it('asks for gate_plan on a run that did not opt in', async () => {
      // The default. A chat-initiated run must still show the plan.
      await reachGate('gate_plan');

      expect(store.getState().pendingGate?.id).toBe('gate_plan');
      expect(store.getState().orchestratorStatus).toBe('awaiting_approval');

      store.getState().resolveGate('approved');
    });

    it('clears the list on a chat-initiated run started after a quick-start', async () => {
      store.setState({ autoApproveGateIds: ['gate_plan'] });

      mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ gdd: makeMockGdd() }) });

      // No opts — chatStore calls startDecomposition with two arguments.
      await store.getState().startDecomposition('make a shooter', '3d');

      expect(Array.from(store.getState().autoApproveGateIds)).toEqual([]);
    });

    it('cancelPipeline clears the list', () => {
      store.setState({ autoApproveGateIds: ['gate_plan'], orchestratorStatus: 'executing' });

      store.getState().cancelPipeline();

      expect(Array.from(store.getState().autoApproveGateIds)).toEqual([]);
    });

    it('resetOrchestrator clears the list', () => {
      store.setState({ autoApproveGateIds: ['gate_plan'] });

      store.getState().resetOrchestrator();

      expect(Array.from(store.getState().autoApproveGateIds)).toEqual([]);
    });
  });
});
