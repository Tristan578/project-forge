/**
 * Building a game from a brief, with the real plan and the real runner (idea.FR-1.OP-01,
 * idea.FR-1.OP-04, #10179). The engine steps answer "done"; asset generation is the real one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand';
import type * as Executors from '@/lib/game-creation/executors';
import type { ExecutorDefinition } from '@/lib/game-creation/types';
import { useBriefStore } from '@/lib/game-creation/briefStore';
import winFixture from '@/lib/game-creation/__fixtures__/idea-score3-v1-win.json';
import sandboxFixture from '@/lib/game-creation/__fixtures__/idea-score3-v1-sandbox.json';
import { createOrchestratorSlice, type OrchestratorSlice } from '../orchestratorSlice';
import { createSliceStore } from './sliceTestTemplate';

vi.mock('@/lib/game-creation/executors', async (original) => {
  const { EXECUTOR_REGISTRY, ...rest } = await original<typeof Executors>();
  const done = (executor: ExecutorDefinition): ExecutorDefinition => ({ ...executor, execute: async () => ({ success: true, output: {} }) });
  return { ...rest, EXECUTOR_REGISTRY: new Map([...EXECUTOR_REGISTRY].map(([name, executor]) => [name, name === 'asset_generate' ? executor : done(executor)])) };
});
vi.mock('@/stores/editorStore', () => ({
  getCommandDispatcher: () => vi.fn(),
  getCommandBatchDispatcher: () => null,
  useEditorStore: { getState: () => ({}) },
}));
const user = vi.hoisted(() => ({ tier: 'starter', tokenBalance: { total: 1000 }, profileLoaded: false }));
vi.mock('@/stores/userStore', () => ({ useUserStore: { getState: () => user } }));

const fetchSpy = vi.fn(async (_url: string) => new Response(JSON.stringify({ reservationId: 'r1' })));
const briefs = () => useBriefStore.getState();
const answer = (gdd: unknown) => fetchSpy.mockImplementationOnce(async () => new Response(JSON.stringify({ gdd })));
const urls = () => fetchSpy.mock.calls.map(([url]) => url);
const DECISION = { id: 'd1', path: 'feelDirective.pacing', question: 'How fast?', options: ['slow', 'fast'] };

let store: StoreApi<OrchestratorSlice>;
const s = () => store.getState();
const winSteps = () => s().currentPlan!.steps.filter(({ executor, input }) => executor === 'game_component' && input.type === 'winCondition');

beforeEach(() => {
  vi.stubGlobal('fetch', fetchSpy);
  fetchSpy.mockClear();
  user.profileLoaded = false;
  briefs().hydrate(undefined);
  store = createSliceStore(createOrchestratorSlice);
});
afterEach(() => vi.unstubAllGlobals());

/** Builds to the end, with every question answered with yes. */
async function build(brief: unknown) {
  expect(await s().startFromBrief(brief)).toEqual([]);
  const run = s().runPipelineFromPlan();
  await vi.waitFor(() => {
    if (s().pendingGate) s().resolveGate('approved');
    expect(['completed', 'failed']).toContain(s().orchestratorStatus);
  });
  await run;
}

describe('startFromBrief', () => {
  it('plans the brief as it is, and waits: no design is asked for, and nothing is paid', async () => {
    expect(await s().startFromBrief(sandboxFixture)).toEqual([]);
    expect(s().orchestratorStatus).toBe('awaiting_approval');
    expect(s().currentPlan!.gdd).toEqual(sandboxFixture);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('builds without a request for a design', async () => {
    await build(sandboxFixture);
    expect(s().orchestratorStatus).toBe('completed');
    expect(urls().length).toBeGreaterThan(0);
    expect(new Set(urls())).toEqual(new Set(['/api/game/pipeline']));
  });

  it('gives a goal only to a game that has to have one', async () => {
    await s().startFromBrief(sandboxFixture);
    expect(winSteps()).toEqual([]);
    s().resetOrchestrator();
    await s().startFromBrief(winFixture);
    expect(winSteps()).toHaveLength(1);
  });

  it('refuses a brief with an error, says which, and leaves everything as it was', async () => {
    const before = s();
    const issues = await s().startFromBrief({ ...winFixture, scenes: [{ ...winFixture.scenes[0], entities: [] }] });
    expect(issues.map(({ code }) => code)).toEqual(['MOVEMENT_WITHOUT_PLAYER', 'ENTITY_REF_MISSING']);
    expect((await s().startFromBrief({})).length).toBeGreaterThan(0);
    expect(s()).toBe(before);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  // idea.FR-1.OP-03 (#10185)
  it('builds up to the token ceiling and not over it, and asks the server for nothing then', async () => {
    const [asset] = winFixture.assetManifest;
    const brief = { ...winFixture, budgets: { tokenCeiling: 45 } };
    const over = { ...brief, assetManifest: [asset, { ...asset, id: 'second' }] };
    // Also when the run asks nothing.
    for (const opts of [undefined, { autoApproveGateIds: ['gate_plan'] }]) {
      expect(await s().startFromBrief(over, opts)).toEqual([expect.objectContaining({
        code: 'BUDGET_EXCEEDED', path: ['budgets', 'tokenCeiling'], message: expect.stringContaining('Raise the limit or make the game smaller') as string,
      })]);
      expect(s().orchestratorStatus).toBe('idle');
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await s().startFromBrief(brief)).toEqual([]);
    expect(s().orchestratorStatus).toBe('awaiting_approval');
  });

  it('waits for open decisions, but lists them when the run asks nothing', async () => {
    const brief = { ...winFixture, openDecisions: [DECISION] };
    expect((await s().startFromBrief(brief)).map(({ code }) => code)).toEqual(['OPEN_DECISION']);
    expect(s().orchestratorStatus).toBe('idle');
    const told = [{ message: expect.stringContaining('How fast?') as string }];
    expect(await s().startFromBrief(brief, { autoApproveGateIds: ['gate_plan', 'gate_assets', 'gate_final'] })).toEqual([]);
    expect(s().orchestratorWarnings).toEqual(told);
    await s().runPipelineFromPlan();
    expect(s().orchestratorStatus).toBe('completed');
    expect(s().orchestratorWarnings).toEqual(expect.arrayContaining(told));
  });

  it('does not follow edits after the start', async () => {
    const brief = structuredClone(winFixture);
    await s().startFromBrief(brief);
    brief.title = 'Changed';
    brief.scenes[0].name = 'Changed';
    expect(s().currentPlan!.gdd).toEqual(winFixture);
  });

  it('does not start beside a run', async () => {
    await s().startFromBrief(winFixture);
    const plan = s().currentPlan;
    expect(await s().startFromBrief(sandboxFixture)).toEqual([]);
    expect(s().currentPlan).toBe(plan);
  });

  it('fails at a required asset, in the words of that step, and never says it is done', async () => {
    const brief = { ...winFixture, assetManifest: [{ ...winFixture.assetManifest[0], priority: 'required' }] };
    const seen: string[] = [];
    store.subscribe(({ orchestratorStatus }) => seen.push(orchestratorStatus));
    await build(brief);
    expect(s().orchestratorStatus).toBe('failed');
    expect(seen).not.toContain('completed');
    const step = s().currentPlan!.steps.find(({ executor }) => executor === 'asset_generate')!;
    expect(s().stepStatuses[step.id]).toBe('failed');
    expect(step.error).toMatchObject({ code: 'ASSET_GENERATION_UNAVAILABLE', userFacingMessage: expect.stringContaining('Asset generation is not available') });
    expect(brief.title).toBe(winFixture.title);
    expect(s().currentPlan!.gdd).toEqual(brief);
  });
});

// idea.FR-1.OP-02 (#10180)
describe('startDecomposition', () => {
  /** What the server sends: a design without ids on its parts. */
  const design = (JSON.parse(JSON.stringify(winFixture), (key, item: unknown) => (key === 'id' && item !== winFixture.id ? undefined : item)));

  it('makes the design the brief of the project, and plans exactly that brief', async () => {
    briefs().createBrief(sandboxFixture);
    answer({ ...design, openDecisions: [DECISION] });
    await s().startDecomposition('a yard', '3d');
    expect(s().orchestratorStatus).toBe('awaiting_approval');
    expect(briefs().brief).toMatchObject({ title: winFixture.title, openDecisions: [DECISION] });
    expect(briefs().brief!.systems.every(({ id }) => Boolean(id))).toBe(true);
    expect(s().currentPlan!.gdd).toEqual(briefs().brief);
    expect(s().orchestratorWarnings).toEqual([{ message: expect.stringContaining('How fast?') as string }]);
    // The design itself was paid for, and is in no total (#10184).
    expect(s().tokenEstimate!.lines!.at(-1)).toMatchObject({ what: 'Writing the brief with AI', tokens: 15, provider: 'Anthropic' });
    briefs().undo();
    expect(briefs().brief).toEqual(sandboxFixture);
  });

  it('asks for no design that could not take the place of a brief that cannot be read', async () => {
    briefs().hydrate({ briefVersion: 9 });
    await s().startDecomposition('a yard', '3d');
    expect(s().orchestratorStatus).toBe('failed');
    expect(s().orchestratorError).toContain('could not be read');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('keeps the limits of the author, and a design that is over one, but does not build it (#10185)', async () => {
    briefs().createBrief(sandboxFixture);
    briefs().setBudgets({ maxSystems: 1 });
    answer(design);
    await s().startDecomposition('a yard', '3d');
    expect(briefs().brief!.budgets).toEqual({ tokenCeiling: 100, maxSystems: 1 });
    expect(briefs().brief!.title).toBe(winFixture.title);
    expect(s().orchestratorStatus).toBe('failed');
    expect(s().orchestratorError).toContain('The number of systems is 4, and the limit is 1.');
    expect(s().orchestratorError).toContain('press Build game there');
    // Nothing can be started, and no tokens are reserved.
    expect(s().currentPlan).toBeNull();
    await s().runPipelineFromPlan();
    expect(urls()).toEqual(['/api/game/decompose']);
    // With the limit raised, the same design is planned without paying for another one.
    briefs().setBudgets({ maxSystems: 4 });
    expect(await s().startFromBrief(briefs().brief)).toEqual([]);
    expect(s().orchestratorStatus).toBe('awaiting_approval');
    expect(urls()).toEqual(['/api/game/decompose']);
  });

  it('names the assets of the design that the plan of the account leaves out (#10185)', async () => {
    user.profileLoaded = true;
    answer({ ...design, budgets: undefined, assetManifest: Array.from({ length: 6 }, (_, i) => ({ ...design.assetManifest[0], description: `Lantern ${i}` })) });
    await s().startDecomposition('a yard', '3d');
    expect(s().orchestratorStatus).toBe('awaiting_approval');
    const told = [{ message: expect.stringContaining('These would be left out: "Lantern 5"') as string }];
    expect(s().orchestratorWarnings).toEqual(told);
    expect(s().currentPlan!.warnings).toEqual(expect.arrayContaining(told.map(({ message }) => message)));
    expect(s().currentPlan!.steps.filter(({ executor }) => executor === 'asset_generate')).toHaveLength(5);
  });

  it('asks for no design while a part of the brief is locked, and names the lock (#10183)', async () => {
    briefs().createBrief(winFixture);
    briefs().setLocked(winFixture.scenes[0].id, true);
    const before = briefs().brief;
    await s().startDecomposition('a yard', '3d');
    expect(s().orchestratorStatus).toBe('failed');
    expect(s().orchestratorError).toContain('"Yard"');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(briefs().brief).toBe(before);
  });

  it.each([
    ['cancelled', () => s().cancelPipeline()],
    ['another project was opened', () => store.setState({ projectRevision: 2 } as Partial<OrchestratorSlice>)],
  ])('throws a late design away: %s', async (_why, meanwhile) => {
    briefs().createBrief(sandboxFixture);
    let arrive!: (response: Response) => void;
    fetchSpy.mockImplementationOnce(() => new Promise((resolve) => { arrive = resolve; }));
    const run = s().startDecomposition('a yard', '3d');
    meanwhile();
    arrive(new Response(JSON.stringify({ gdd: design })));
    await run;
    expect(briefs().brief).toEqual(sandboxFixture);
    expect(s().currentPlan).toBeNull();
    expect(s().orchestratorStatus).toBe('cancelled');
  });

  it('says so when the design is no brief, and leaves the brief alone', async () => {
    briefs().createBrief(sandboxFixture);
    answer({ title: 'x' });
    await s().startDecomposition('a yard', '3d');
    expect(s().orchestratorError).toContain('could not be used');
    expect(briefs().brief).toEqual(sandboxFixture);
  });
});
