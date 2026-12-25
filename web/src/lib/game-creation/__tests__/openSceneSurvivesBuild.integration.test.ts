// @vitest-environment jsdom
/**
 * A game that is built beside a scene with unsaved work (#10746, #10744): the real store, the real
 * scene list and the real pipeline, with an engine that holds one scene and one project type.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
  const engine = { type: '3d', names: ['Rock'], canExport: true };
  setCommandDispatcher((command: string, payload: unknown) => {
    if (command === 'set_project_type') engine.type = (payload as { projectType: string }).projectType;
    if (command === 'new_scene') engine.names = [];
    if (command === 'export_scene') {
      const { requestId } = payload as { requestId?: string };
      if (!engine.canExport) return { success: false, error: 'no' };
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
});
