import { StrictMode } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _forgetProjectStartsInMemory, readProjectStart, stashProjectStart,
} from '@/lib/onboarding/projectStart';
import { SAVE_PROJECT_EVENT } from '@/lib/projects/requestSave';
import { SCENE_LOADED_EVENT } from '@/lib/scenes/checkpointRecovery';
import { loadAutoSaveEntry } from '@/lib/storage/autoSave';
import { trackEvent } from '@/lib/analytics/posthog';
import { setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { createFakeEngineDispatcher } from '@/stores/slices/__tests__/sceneSliceTestStore';
import { useOnboardingAttemptStore } from '@/stores/onboardingAttemptStore';
import { useOnboardingStore } from '@/stores/onboardingStore';
import { useUserStore } from '@/stores/userStore';
import { runPipeline } from '@/lib/game-creation/pipelineRunner';
import type { OrchestratorPlan } from '@/lib/game-creation/types';
import { _forgetProjectPlans } from '@/stores/slices/orchestratorSlice';
import { useProjectStart } from '../useProjectStart';

vi.mock('@/lib/game-creation/pipelineRunner', () => ({ runPipeline: vi.fn() }));

vi.mock('@/lib/analytics/posthog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/analytics/posthog')>()), trackEvent: vi.fn(),
}));

vi.mock('@/lib/storage/autoSave', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/storage/autoSave')>()), loadAutoSaveEntry: vi.fn(async () => null),
}));

const TEXT = 'a space platformer with lasers';
const openQuickStart = vi.fn();
const fetchBalance = vi.fn(async () => {});

const profile = (spendableTokens: number) => {
  useUserStore.setState({ tier: 'starter', spendableTokens, activeFeatures: null, profileLoaded: true, createdAt: '2026-12-01T00:00:00Z' });
};
const start = () => renderHook(() => useProjectStart(openQuickStart), { wrapper: StrictMode });
/** A save is asked for two frames after a build. */
const frames = () => act(() => new Promise<void>((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))); }));
/** What a reload leaves. */
const reload = () => { cleanup(); _forgetProjectStartsInMemory(); };

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  _forgetProjectStartsInMemory();
  useUserStore.setState({ tier: 'starter', spendableTokens: 0, activeFeatures: null, profileLoaded: false, createdAt: null, tokenBalance: null, fetchBalance });
  useEditorStore.setState({ projectId: 'p1', orchestratorStatus: 'idle', orchestratorError: null, savesWhenBuilt: false });
  useOnboardingAttemptStore.getState().endAttempt();
});
afterEach(cleanup);

describe('useProjectStart with a description (#10149)', () => {
  it('waits for the profile, holds back the welcome dialog meanwhile, and opens once', async () => {
    stashProjectStart('p1', { kind: 'description', text: TEXT });
    const { result } = start();
    expect(result.current).toMatchObject({ holdsWelcome: true, idea: null });
    expect(openQuickStart).not.toHaveBeenCalled();

    act(() => profile(50));
    await waitFor(() => expect(openQuickStart).toHaveBeenCalled());
    expect(openQuickStart).toHaveBeenCalledTimes(1);
    expect(result.current).toMatchObject({ holdsWelcome: true, idea: { text: TEXT, agreed: true } });
    // The plan compares its cost with this.
    expect(fetchBalance).toHaveBeenCalled();
    expect(useOnboardingStore.getState().onboardingPath).toBe('ai');
    expect(useOnboardingAttemptStore.getState().pending).toBe(true);
  });

  it('opens once when everything is known from the start', async () => {
    stashProjectStart('p1', { kind: 'description', text: TEXT });
    profile(50);
    useUserStore.setState({ tokenBalance: { monthlyRemaining: 50, monthlyTotal: 50, addon: 0, total: 50, nextRefillDate: null } });
    start();
    await waitFor(() => expect(openQuickStart).toHaveBeenCalled());
    expect(openQuickStart).toHaveBeenCalledTimes(1);
    expect(readProjectStart('p1')?.tries).toBe(1);
  });

  it('gives the text back after a reload, and does not plan again by itself', async () => {
    stashProjectStart('p1', { kind: 'description', text: TEXT });
    profile(50);
    start();
    await waitFor(() => expect(openQuickStart).toHaveBeenCalledTimes(1));
    reload();
    const { result } = start();
    await waitFor(() => expect(openQuickStart).toHaveBeenCalledTimes(2));
    expect(result.current.idea).toMatchObject({ text: TEXT, agreed: false, note: expect.stringContaining('reloaded') });
  });

  it('does not plan for an account whose tokens are gone, and keeps the text', async () => {
    stashProjectStart('p1', { kind: 'description', text: TEXT });
    profile(0);
    const { result } = start();
    await waitFor(() => expect(openQuickStart).toHaveBeenCalledTimes(1));
    expect(result.current.idea).toEqual({ text: TEXT, agreed: false });
  });

  it('leaves it to the server when the profile could not be loaded', async () => {
    stashProjectStart('p1', { kind: 'description', text: TEXT });
    useUserStore.setState({ profileLoaded: true });
    const { result } = start();
    await waitFor(() => expect(result.current.idea).toEqual({ text: TEXT, agreed: true }));
  });

  it('is over when the dialog is closed', async () => {
    stashProjectStart('p1', { kind: 'description', text: TEXT });
    profile(50);
    const { result } = start();
    await waitFor(() => expect(result.current.idea).not.toBeNull());
    act(() => result.current.forgetIdea());
    expect(result.current).toMatchObject({ holdsWelcome: false, idea: null });
    reload();
    expect(readProjectStart('p1')).toBeNull();
  });

  it('is over for a reload when the game is being built', async () => {
    stashProjectStart('p1', { kind: 'description', text: TEXT });
    profile(50);
    const { result } = start();
    await waitFor(() => expect(result.current.idea).not.toBeNull());
    act(() => { useEditorStore.setState({ orchestratorStatus: 'awaiting_approval' }); });
    expect(readProjectStart('p1')).not.toBeNull();
    act(() => { useEditorStore.setState({ orchestratorStatus: 'executing' }); });
    expect(readProjectStart('p1')).toBeNull();
  });

  it('saves the built game once, also when the dialog was closed meanwhile', async () => {
    const onSave = vi.fn();
    window.addEventListener(SAVE_PROJECT_EVENT, onSave);
    stashProjectStart('p1', { kind: 'description', text: TEXT });
    profile(50);
    const { result } = start();
    await waitFor(() => expect(result.current.idea).not.toBeNull());
    act(() => { useEditorStore.setState({ orchestratorStatus: 'executing' }); });
    act(() => result.current.forgetIdea());
    fetchBalance.mockClear();
    act(() => { useEditorStore.setState({ orchestratorStatus: 'completed' }); });
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    await frames();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(fetchBalance).toHaveBeenCalledTimes(1);
    window.removeEventListener(SAVE_PROJECT_EVENT, onSave);
  });

  it('does not save a game that was built into a project with work of its own', async () => {
    const onSave = vi.fn();
    window.addEventListener(SAVE_PROJECT_EVENT, onSave);
    profile(50);
    start();
    act(() => { useEditorStore.setState({ orchestratorStatus: 'executing' }); });
    act(() => { useEditorStore.setState({ orchestratorStatus: 'completed' }); });
    await frames();
    expect(onSave).not.toHaveBeenCalled();
    window.removeEventListener(SAVE_PROJECT_EVENT, onSave);
  });

  it('shows the plan that is already there when the person left the project and is back (#10663)', async () => {
    stashProjectStart('p1', { kind: 'description', text: TEXT });
    profile(50);
    useEditorStore.setState({ orchestratorStatus: 'awaiting_approval' });
    start();
    await waitFor(() => expect(openQuickStart).toHaveBeenCalledTimes(1));
    expect(useEditorStore.getState().orchestratorStatus).toBe('awaiting_approval');
    expect(readProjectStart('p1')?.tries).toBe(0);
  });

  it('saves the game that is built after coming back, when its first build was stopped (#10663)', async () => {
    const onSave = vi.fn();
    window.addEventListener(SAVE_PROJECT_EVENT, onSave);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ reservationId: 'r1' }))));
    setCommandDispatcher(() => ({ success: true }));
    let finish!: () => void;
    vi.mocked(runPipeline).mockImplementation(async (plan, _executors, _ctx, callbacks) => {
      callbacks?.onPlanStatusChange?.('executing');
      await new Promise<void>((resolve) => { finish = resolve; });
      callbacks?.onPlanStatusChange?.('completed');
      return plan;
    });
    const editor = () => useEditorStore.getState();
    const build = async (leave: boolean) => {
      vi.mocked(runPipeline).mockClear();
      let run!: Promise<void>;
      act(() => { run = editor().runPipelineFromPlan(); });
      await waitFor(() => expect(runPipeline).toHaveBeenCalled());
      if (leave) { cleanup(); editor().openOrchestratorProject(null); }
      await act(async () => { finish(); await run; });
    };
    _forgetProjectPlans();
    editor().openOrchestratorProject('p1');
    stashProjectStart('p1', { kind: 'description', text: TEXT });
    profile(50);
    const { result } = start();
    await waitFor(() => expect(result.current.idea).not.toBeNull());
    act(() => {
      editor().setPlan({
        id: 'plan', projectId: 'x', gdd: { projectType: '3d' }, steps: [{ id: 's1', executor: 'scene_create', status: 'pending' }],
        tokenEstimate: { totalEstimated: 10, totalVarianceHigh: 12 }, approvalGates: [], warnings: [],
      } as unknown as OrchestratorPlan);
    });
    await build(true);
    await frames();
    expect(onSave).not.toHaveBeenCalled();
    // The description is gone, because a build had started.
    expect(readProjectStart('p1')).toBeNull();

    editor().openOrchestratorProject('p1');
    start();
    await build(false);
    await frames();
    expect(onSave).toHaveBeenCalledTimes(1);
    // The next one is the person's own to save.
    await build(false);
    await frames();
    expect(onSave).toHaveBeenCalledTimes(1);
    _forgetProjectPlans();
    vi.unstubAllGlobals();
    window.removeEventListener(SAVE_PROJECT_EVENT, onSave);
  });

  it('says why the planning failed that went on while the person was away, and does not begin again', async () => {
    stashProjectStart('p1', { kind: 'description', text: TEXT });
    profile(50);
    useEditorStore.setState({ orchestratorStatus: 'failed', orchestratorError: 'Too many games at once.' });
    const { result } = start();
    await waitFor(() => expect(result.current.idea).toEqual({
      text: TEXT, agreed: false, note: 'Your game could not be planned while you were away. Too many games at once.',
    }));
  });

  it('says that also when this browser kept unsaved work', async () => {
    vi.mocked(loadAutoSaveEntry).mockResolvedValue({ projectId: 'p1' } as unknown as Awaited<ReturnType<typeof loadAutoSaveEntry>>);
    stashProjectStart('p1', { kind: 'description', text: TEXT });
    profile(50);
    useEditorStore.setState({ orchestratorStatus: 'failed', orchestratorError: 'Too many.' });
    const { result } = start();
    await waitFor(() => expect(result.current.idea).toMatchObject({ text: TEXT, note: expect.stringContaining('Too many.') }));
    vi.mocked(loadAutoSaveEntry).mockResolvedValue(null);
  });

  it('shows a plan that is there also when this browser kept unsaved work', async () => {
    vi.mocked(loadAutoSaveEntry).mockResolvedValue({ projectId: 'p1' } as unknown as Awaited<ReturnType<typeof loadAutoSaveEntry>>);
    stashProjectStart('p1', { kind: 'description', text: TEXT });
    profile(50);
    useEditorStore.setState({ orchestratorStatus: 'awaiting_approval' });
    start();
    await waitFor(() => expect(openQuickStart).toHaveBeenCalledTimes(1));
    vi.mocked(loadAutoSaveEntry).mockResolvedValue(null);
  });

  it('does nothing for a project that has none, or for another project', () => {
    stashProjectStart('p2', { kind: 'description', text: TEXT });
    profile(50);
    expect(start().result.current).toMatchObject({ holdsWelcome: false, idea: null });
    expect(openQuickStart).not.toHaveBeenCalled();
  });
});

describe('useProjectStart with a template (#10150)', () => {
  const onSave = vi.fn();
  const sceneLoaded = () => act(async () => { window.dispatchEvent(new Event(SCENE_LOADED_EVENT)); });
  const real = useEditorStore.getState();
  const loadTemplate = vi.fn(real.loadTemplate);
  let isAttached = false;

  beforeEach(() => {
    isAttached = false;
    window.addEventListener(SAVE_PROJECT_EVENT, onSave);
    stashProjectStart('p1', { kind: 'template', templateId: 'platformer' });
    useOnboardingStore.setState({ isNewUser: true, onboardingCompleted: false, onboardingPath: null });
    loadTemplate.mockReset().mockResolvedValue({ success: true, entityCount: 1, skippedEntityIds: [] });
    useEditorStore.setState({ cloudSaveStatus: 'idle', loadTemplate, isEngineAttached: () => isAttached, sceneName: 'Star Run' });
  });
  afterEach(() => {
    window.removeEventListener(SAVE_PROJECT_EVENT, onSave);
    useEditorStore.setState({ loadTemplate: real.loadTemplate, isEngineAttached: real.isEngineAttached });
  });

  it('waits for the project\'s own scene, and then opens it once and saves it', async () => {
    const { result } = start();
    await act(async () => {});
    expect(loadTemplate).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ holdsWelcome: true, isOpeningTemplate: true });

    await sceneLoaded();
    await waitFor(() => expect(result.current.isOpeningTemplate).toBe(false));
    await sceneLoaded();
    expect(loadTemplate).toHaveBeenCalledExactlyOnceWith('platformer');
    expect(vi.mocked(trackEvent).mock.calls).toEqual([
      ['template_used', { templateId: 'platformer' }],
      ['template_applied', { templateId: 'platformer', source: 'dashboard' }],
    ]);
    expect(useOnboardingStore.getState()).toMatchObject({ onboardingPath: 'template', onboardingCompleted: true });
    expect(result.current).toMatchObject({ holdsWelcome: false, templateFailure: null });
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    // Until the page sees it saved, a tab that is closed too early would leave an empty project.
    expect(readProjectStart('p1')).toMatchObject({ tries: 0 });
    act(() => { useEditorStore.setState({ cloudSaveStatus: 'saved' }); });
    reload();
    expect(readProjectStart('p1')).toBeNull();
  });

  it('leaves unsaved work alone that this browser kept', async () => {
    vi.mocked(loadAutoSaveEntry).mockResolvedValue({ projectId: 'p1' } as unknown as Awaited<ReturnType<typeof loadAutoSaveEntry>>);
    const { result } = start();
    await sceneLoaded();
    await waitFor(() => expect(result.current.isOpeningTemplate).toBe(false));
    expect(loadTemplate).not.toHaveBeenCalled();
    expect(readProjectStart('p1')).toBeNull();
    vi.mocked(loadAutoSaveEntry).mockResolvedValue(null);
  });

  it('can be left out while it waits, but not while it loads', async () => {
    loadTemplate.mockReturnValue(new Promise(() => {}));
    const waiting = start();
    act(() => waiting.result.current.skipTemplate?.());
    expect(waiting.result.current).toMatchObject({ isOpeningTemplate: false, holdsWelcome: false });
    await sceneLoaded();
    expect(loadTemplate).not.toHaveBeenCalled();
    expect(readProjectStart('p1')).toBeNull();
    cleanup();

    stashProjectStart('p1', { kind: 'template', templateId: 'platformer' });
    const loading = start();
    await sceneLoaded();
    expect(loading.result.current).toMatchObject({ isOpeningTemplate: true, skipTemplate: null });
  });

  it('stops saying that it opens when the project itself could not be opened', () => {
    const { result } = start();
    act(() => { useEditorStore.setState({ sceneLoadError: { reason: 'Refused.', at: 0 } }); });
    expect(result.current.isOpeningTemplate).toBe(false);
    expect(readProjectStart('p1')).not.toBeNull();
    act(() => { useEditorStore.setState({ sceneLoadError: null }); });
  });

  it('puts the template in the project, under the project\'s name', async () => {
    loadTemplate.mockImplementation(real.loadTemplate);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const engine = createFakeEngineDispatcher(useEditorStore as any);
    setCommandDispatcher(engine);
    const { result } = start();
    await sceneLoaded();
    await waitFor(() => expect(result.current.isOpeningTemplate).toBe(false));
    expect(result.current.templateFailure).toBeNull();
    const { PLATFORMER_TEMPLATE } = await import('@/data/templates/platformer');
    const { sceneGraph, allScripts } = useEditorStore.getState();
    expect(Object.keys(sceneGraph.nodes)).toHaveLength(PLATFORMER_TEMPLATE.sceneData.entities.length + 1); // The engine's camera.
    expect(Object.keys(allScripts).sort()).toEqual(Object.keys(PLATFORMER_TEMPLATE.scripts).sort());
    const load = engine.mock.calls.find(([command]) => command === 'load_scene');
    expect(JSON.parse((load?.[1] as { json: string }).json)).toMatchObject({ metadata: { name: 'Star Run' } });
  });

  it('does not wait when the engine still runs from the project before', async () => {
    isAttached = true;
    start();
    await waitFor(() => expect(loadTemplate).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(loadTemplate).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['is refused', async () => ({ success: false as const, error: 'The engine refused.' }), 'The engine refused.'],
    ['throws', async () => { throw new Error('x'); }, 'Your template could not be opened. Please try again.'],
  ])('says why when it %s, and does not try again after a reload', async (_what, load, message) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    loadTemplate.mockImplementation(load);
    const { result } = start();
    await sceneLoaded();
    await waitFor(() => expect(result.current.templateFailure).toBe(message));
    expect(result.current.holdsWelcome).toBe(true);
    expect(trackEvent).not.toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
    expect(readProjectStart('p1')).toBeNull();
    act(() => result.current.dismissTemplateFailure());
    expect(result.current).toMatchObject({ templateFailure: null, holdsWelcome: false });
    expect(useOnboardingStore.getState().onboardingCompleted).toBe(true);
  });

  it('is opened again when the page was reloaded meanwhile, but not forever', async () => {
    loadTemplate.mockReturnValue(new Promise(() => {}));
    for (let round = 0; round < 2; round += 1) {
      start();
      await sceneLoaded();
      reload();
    }
    expect(loadTemplate).toHaveBeenCalledTimes(2);
    const { result } = start();
    await sceneLoaded();
    expect(loadTemplate).toHaveBeenCalledTimes(2);
    expect(result.current.templateFailure).toContain('could not be opened');
  });
});
