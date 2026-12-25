// @vitest-environment jsdom
/**
 * A script draft belongs to its scene (#10643). A copy of a scene has the same entity ids,
 * so a draft that outlived a scene switch was saved into the copy.
 *
 * Runs the real store, scene files and assistant tool against an engine that keeps a scene.
 * The engine answers within one frame, and exports before it applies a change: the order
 * inside a frame is not fixed, and this is the worst one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@/lib/scripting/scriptDrafts';
import { offerEngineAnswer } from '@/lib/engine/engineAnswers';
import { sceneFixture } from '@/lib/scenes/__tests__/sceneFixture';
import { SCENE_CAPTURE_TIMEOUT_MS, SCENE_EXPORTED_EVENT } from '@/lib/scenes/captureScene';
import { SCENE_LOADED_EVENT } from '@/lib/scenes/checkpointRecovery';
import { SCENE_APPLIED_TIMEOUT_MS } from '@/lib/scenes/sceneApplied';
import { loadProjectScenes, saveProjectScenes } from '@/lib/scenes/sceneManager';
import { sceneManagementHandlers } from '@/lib/chat/handlers/sceneManagementHandlers';
import type { ToolCallContext } from '@/lib/chat/handlers/types';
import { showInfo } from '@/lib/toast';
import { setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { hasScriptDrafts, keepScriptDraft } from '@/stores/scriptDraftStore';

vi.mock('@/lib/toast', async (importOriginal) => ({ ...await importOriginal<object>(), showInfo: vi.fn() }));

const before = useEditorStore.getState();
const level = (source: string) => ({
  ...sceneFixture('Level 1'),
  entities: [{
    entityId: 'hero', entityType: 'cube', name: 'Hero', visible: true,
    transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
    parentId: null, materialData: null, lightData: null, physicsData: null, physicsEnabled: false,
    scriptData: { source, enabled: true, template: null },
  }],
});
type Level = ReturnType<typeof level>;

let live: Level;
let queue: Array<{ command: string; payload: Record<string, unknown> }>;

function frame() {
  const work = queue.splice(0);
  for (const { command, payload } of work) {
    if (command === 'export_scene') {
      window.dispatchEvent(new CustomEvent(SCENE_EXPORTED_EVENT, { detail: { json: JSON.stringify(live), name: 'x', requestId: payload.requestId } }));
    }
  }
  for (const { command, payload } of work) {
    if (command === 'get_post_processing') offerEngineAnswer('QUERY_POST_PROCESSING', {});
    if (command === 'set_script') live = level(payload.source as string);
    if (command === 'load_scene') live = JSON.parse(payload.json as string) as Level;
    if (command === 'new_scene') live = { ...level(''), entities: [] };
    if (command === 'load_scene' || command === 'new_scene') window.dispatchEvent(new CustomEvent(SCENE_LOADED_EVENT));
  }
}

const sourceIn = (sceneId: string) => (loadProjectScenes().scenes.find((s) => s.id === sceneId)?.data as unknown as Level).entities[0].scriptData.source;
const storeScripts = () => useEditorStore.getState().allScripts;

let clock: ReturnType<typeof setInterval>;
let first: string;
let copy: string;

beforeEach(async () => {
  localStorage.clear();
  vi.mocked(showInfo).mockClear();
  live = level('old');
  queue = [];
  clock = setInterval(frame, 5);
  setCommandDispatcher((command, payload) => {
    queue.push({ command, payload: (payload ?? {}) as Record<string, unknown> });
    return { success: true };
  });
  const project = loadProjectScenes();
  saveProjectScenes(project);
  first = project.activeSceneId;
  useEditorStore.setState({
    engineMode: 'edit', projectId: null, sceneLoadError: null,
    allScripts: { hero: { source: 'old', enabled: true } },
    sceneGraph: { ...before.sceneGraph, rootIds: ['hero'], nodes: { hero: { entityId: 'hero', name: 'Hero', parentId: null, children: [], components: [], visible: true } } },
  });
  await useEditorStore.getState().duplicateScene(first);
  copy = loadProjectScenes().scenes.find((s) => s.id !== first)!.id;
  keepScriptDraft('hero', { source: 'edited in Level 1', base: 'old' });
});
afterEach(() => {
  clearInterval(clock);
  vi.useRealTimers();
  vi.restoreAllMocks();
  setCommandDispatcher(null as never);
  useEditorStore.setState(before, true);
});

describe('a script draft and a change of scene', () => {
  it.each([
    ['the scene browser', () => useEditorStore.getState().switchScene(copy)],
    ['the assistant', () => sceneManagementHandlers.switch_scene({ sceneId: copy }, { store: useEditorStore.getState() } as unknown as ToolCallContext)],
  ])('saves the draft into the scene it was typed in: %s', async (_who, switchToCopy) => {
    await switchToCopy();
    expect(loadProjectScenes().activeSceneId).toBe(copy);
    expect(sourceIn(first)).toBe('edited in Level 1');
    expect(sourceIn(copy)).toBe('old');
    expect(hasScriptDrafts()).toBe(false);
    // Play runs what the store has: the script of this scene, with nothing selected yet.
    expect(storeScripts().hero?.source).toBe('old');
    frame();
    expect(live.entities[0].scriptData.source).toBe('old');
    expect(showInfo).not.toHaveBeenCalled();
  });

  // It used to show the transition alone, and to answer that the scene was loaded (#10820).
  it('opens the scene that the assistant names, with a transition, before it answers', async () => {
    const [from, to] = loadProjectScenes().scenes;
    const answer = await sceneManagementHandlers.load_scene_with_transition({ sceneName: to.name, duration: 40 }, { store: useEditorStore.getState() } as unknown as ToolCallContext);
    expect(answer).toMatchObject({ success: true });
    expect(live.entities[0].scriptData.source, 'the engine has the other scene').toBe('old');
    expect([loadProjectScenes().activeSceneId, useEditorStore.getState().activeSceneId]).toEqual([to.id, to.id]);
    expect(sourceIn(from.id), 'unsaved work stays in the scene it was made in').toBe('edited in Level 1');
  });

  it('does not say that a scene is open while the engine has not applied it', async () => {
    clearInterval(clock);
    vi.useFakeTimers();
    clock = setInterval(() => {
      queue = queue.filter(({ command }) => command !== 'load_scene');
      frame();
    }, 5);
    let answer: object | undefined;
    void sceneManagementHandlers.switch_scene({ sceneId: copy }, { store: useEditorStore.getState() } as unknown as ToolCallContext).then((result) => { answer = result; });
    await vi.advanceTimersByTimeAsync(SCENE_APPLIED_TIMEOUT_MS - 1000);
    expect(answer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2000);
    expect(answer).toMatchObject({ success: false, error: expect.stringContaining('did not show it') });
  });

  it('answers the assistant while the tab is hidden, stays in the scene and keeps the code', async () => {
    clearInterval(clock); // no frames in a hidden tab
    vi.useFakeTimers();
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const answer = sceneManagementHandlers.switch_scene({ sceneId: copy }, { store: useEditorStore.getState() } as unknown as ToolCallContext);
    await vi.advanceTimersByTimeAsync(SCENE_CAPTURE_TIMEOUT_MS + 1);
    expect((await answer).success).toBe(false);
    expect(loadProjectScenes().activeSceneId).toBe(first);
    expect(storeScripts().hero?.source).toBe('edited in Level 1');
  });

  it('copies a scene with the draft in it', async () => {
    await useEditorStore.getState().duplicateScene(first);
    const newest = loadProjectScenes().scenes.at(-1)!.id;
    expect(newest).not.toBe(copy);
    expect(sourceIn(newest)).toBe('edited in Level 1');
  });

  it.each([
    ['a file', () => useEditorStore.getState().loadScene(JSON.stringify(level('from the file'))), 'from the file'],
    ['a new scene', () => useEditorStore.getState().newScene(), undefined],
  ])('drops the draft and the scripts when %s takes the place of the scene, and says so', (_what, open, source) => {
    expect(open()).toBe(true);
    expect(hasScriptDrafts()).toBe(false);
    expect(storeScripts().hero?.source).toBe(source);
    expect(showInfo).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('gone'));
  });

  it('keeps the draft when the engine refuses the other scene', () => {
    setCommandDispatcher(() => ({ success: false, error: 'no' }));
    expect(useEditorStore.getState().loadScene(JSON.stringify(level('x')), { rejectionStrandsEditor: false })).toBe(false);
    expect(hasScriptDrafts()).toBe(true);
    expect(storeScripts().hero?.source).toBe('old');
  });
});
