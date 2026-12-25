// @vitest-environment jsdom
/**
 * A game that is built beside a scene with unsaved work (#10746, #10744): the real store, the real
 * scene list and the real pipeline, with an engine that holds one scene and one project type.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachFixtureValidator } from '@/lib/scenes/__tests__/sceneFixture';
import { createInitialProject, loadProjectScenes, saveProjectScenes, type SceneFileData } from '@/lib/scenes/sceneManager';
import { emptySceneFile, setSceneValidator } from '@/lib/scenes/sceneValidation';
import { setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { sceneCreateExecutor } from '../executors/sceneCreateExecutor';
import { runPipeline } from '../pipelineRunner';
import type { ExecutorContext, ExecutorDefinition, OrchestratorPlan } from '../types';

const P = 'project';
const editor = () => useEditorStore.getState();

/** Exports what it holds, as `build_scene_file` does: with its live type. */
function startEngine() {
  const engine = { type: '3d', names: ['Rock'], canExport: true, onExport: () => {} };
  setCommandDispatcher((command: string, payload: unknown) => {
    if (command === 'set_project_type') engine.type = (payload as { projectType: string }).projectType;
    if (command === 'new_scene') engine.names = [];
    if (command === 'export_scene') {
      const { requestId } = payload as { requestId?: string };
      if (!engine.canExport) return { success: false, error: 'no' };
      engine.onExport();
      const scene = {
        ...emptySceneFile('Main', engine.type as '2d' | '3d'),
        entities: engine.names.map((name) => ({
          entityId: name, name, entityType: 'cube', visible: true, parentId: null,
          transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
        })),
      };
      queueMicrotask(() => window.dispatchEvent(new CustomEvent('forge:scene-exported', { detail: { json: JSON.stringify(scene), name: 'Main', requestId } })));
    }
    return { success: true };
  });
  return engine;
}

const plan = (): OrchestratorPlan => ({
  id: 'plan', projectId: 'x', gdd: { projectType: '2d', scenes: [], systems: [] }, warnings: [], status: 'planning',
  steps: [
    { id: 's0', executor: 'plan_present', input: {}, dependsOn: [], maxRetries: 0, optional: false, status: 'pending' },
    { id: 's1', executor: 'scene_create', input: { name: 'Jump' }, dependsOn: ['s0'], maxRetries: 0, optional: false, status: 'pending' },
  ],
  approvalGates: [{ id: 'gate_plan', label: '', description: '', afterStepId: 's0', status: 'pending', displayData: {} }],
  tokenEstimate: { totalEstimated: 0, totalVarianceHigh: 0 },
} as unknown as OrchestratorPlan);

async function build(decision: 'approved' | 'rejected') {
  const ctx: ExecutorContext = {
    dispatchCommand: () => {}, getStore: editor, projectType: '2d', userTier: 'creator', signal: new AbortController().signal,
    resolveStepOutput: () => undefined, resolveStepOutputs: () => [],
  };
  const present: ExecutorDefinition = { ...sceneCreateExecutor, name: 'plan_present', execute: async () => ({ success: true, output: {} }) };
  return runPipeline(plan(), new Map<ExecutorDefinition['name'], ExecutorDefinition>([['plan_present', present], ['scene_create', sceneCreateExecutor]]), ctx, {
    onStepComplete: () => {}, onGateReached: async () => decision, onPlanStatusChange: () => {},
  } as Parameters<typeof runPipeline>[3]);
}

const kindAndObjects = (data: SceneFileData | null | undefined) => [
  data?.metadata?.projectType, ((data?.entities ?? []) as Array<{ name: string }>).map(({ name }) => name),
];

describe('building a 2D game beside an open 3D scene', () => {
  beforeEach(() => {
    localStorage.clear();
    attachFixtureValidator();
    const list = createInitialProject();
    saveProjectScenes(list, P);
    editor().setProjectId(P);
    editor().setScenes(list.scenes.map(({ id, name, isStartScene }) => ({ id, name, isStartScene })), list.activeSceneId);
    useEditorStore.setState({ projectType: '3d' });
  });
  afterEach(() => {
    setCommandDispatcher(null as never);
    setSceneValidator(null);
    useEditorStore.setState({ projectId: null });
  });

  it('stores the unsaved work, in 3D, and makes the new scene in 2D', async () => {
    const engine = startEngine();
    await build('approved');
    const [open, game] = loadProjectScenes(P).scenes;
    expect(kindAndObjects(open.data)).toEqual(['3d', ['Rock']]);
    expect(kindAndObjects(game.data)).toEqual(['2d', []]);
    expect(engine).toMatchObject({ type: '2d', names: [] });
    expect(editor().projectType).toBe('2d');
  });

  it('changes nothing when the plan is rejected', async () => {
    const engine = startEngine();
    await build('rejected');
    expect(engine).toMatchObject({ type: '3d', names: ['Rock'] });
    expect(editor().projectType).toBe('3d');
    expect(loadProjectScenes(P).scenes).toHaveLength(1);
  });

  it('leaves the open scene where it is when the engine does not hand it over', async () => {
    const engine = startEngine();
    engine.canExport = false;
    await build('approved');
    expect(engine).toMatchObject({ type: '3d', names: ['Rock'] });
    expect(loadProjectScenes(P).scenes).toHaveLength(1);
  });

  describe('and nothing takes its place when', () => {
    const expectUntouched = (engine: ReturnType<typeof startEngine>, why: string | null) => {
      expect(why).not.toBeNull();
      expect(engine).toMatchObject({ type: '3d', names: ['Rock'] });
    };
    beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
    afterEach(() => { vi.restoreAllMocks(); useEditorStore.setState({ sceneLoadError: null }); });

    it('the browser storage is full', async () => {
      const engine = startEngine();
      const before = localStorage.getItem('forge-project-scenes:v2:project:project');
      expect(before).not.toBeNull();
      const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
      const why = await editor().storeOpenScene();
      await build('approved');
      write.mockRestore();
      expect(why).toContain('could not be stored');
      expectUntouched(engine, why);
      expect(localStorage.getItem('forge-project-scenes:v2:project:project')).toBe(before);
    });

    it('another project was opened meanwhile', async () => {
      const engine = startEngine();
      saveProjectScenes(createInitialProject(), 'other');
      const other = JSON.stringify(loadProjectScenes('other'));
      engine.onExport = () => { useEditorStore.setState({ projectId: 'other' }); };
      const why = await editor().storeOpenScene();
      expect(why).toContain('Another project');
      expectUntouched(engine, why);
      expect(JSON.stringify(loadProjectScenes('other'))).toBe(other);
      expect(loadProjectScenes(P).scenes[0].data).toBeNull();
    });

    it('the open scene had failed to load, so the engine holds something else', async () => {
      const engine = startEngine();
      useEditorStore.setState({ sceneLoadError: { reason: 'It could not be read.', at: 0 } });
      const why = await editor().storeOpenScene();
      await build('approved');
      expect(why).toBe('It could not be read. Reload the page, then try again.');
      expectUntouched(engine, why);
      expect(loadProjectScenes(P).scenes).toHaveLength(1);
      expect(loadProjectScenes(P).scenes[0].data).toBeNull();
    });
  });
});
