// @vitest-environment jsdom
/** Which scene is looked at. What is missing from it has tests in `missingWhenPublished.test.ts`. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { attachFixtureValidator, sceneFixture } from '@/lib/scenes/__tests__/sceneFixture';
import { loadProjectScenes, saveProjectScenes } from '@/lib/scenes/sceneManager';
import { useDialogueStore } from '@/stores/dialogueStore';
import { useEditorStore } from '@/stores/editorStore';
import { setSceneDispatcher } from '@/stores/slices/sceneSlice';
import { conversationsInGame, missingFromGame } from '../gameContents';

const withScript = (name: string) => ({
  ...sceneFixture(name),
  entities: [{ entityId: 'a', entityType: 'cube', name: 'A', visible: true, parentId: null, transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, scriptData: { source: 'x()', enabled: true } }],
});
const parts = async (sceneId?: string) => (await missingFromGame(sceneId))?.map(({ part }) => part);

beforeEach(() => {
  attachFixtureValidator();
  localStorage.clear();
  const entry = (id: string, isStartScene: boolean, data: object) => ({ id, name: id, isStartScene, data: data as never, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' });
  saveProjectScenes({ version: '1.0', activeSceneId: 'open', scenes: [entry('open', true, sceneFixture('old')), entry('other', false, withScript('other'))] }, 'p');
  useEditorStore.setState({ projectId: 'p', activeSceneId: 'open', scenes: [{ id: 'open', name: 'open', isStartScene: true }, { id: 'other', name: 'other', isStartScene: false }] });
});
afterEach(() => { setSceneDispatcher(null as never); useDialogueStore.setState({ dialogueTrees: {} }); });

it('is the open scene as the engine has it now, and not as it is stored', async () => {
  setSceneDispatcher((command) => {
    if (command === 'export_scene') queueMicrotask(() => window.dispatchEvent(new CustomEvent('forge:scene-exported', { detail: { json: JSON.stringify(withScript('now')), name: 'now' } })));
    return { success: true };
  });
  expect(await parts()).toEqual(['scripts']);
});

it('is another scene as it is stored, with the conversations of the project that it can start', async () => {
  const tree = (id: string) => ({ id, name: `Talk ${id}`, startNodeId: 'n', variables: {}, nodes: [{ id: 'n', type: 'text', speaker: 'G', text: 'Hi', next: null }] });
  useDialogueStore.setState({ dialogueTrees: { t: tree('t'), draft: tree('draft') } as never });
  expect(await parts('other')).toEqual(['scripts']);
  expect(await conversationsInGame('other')).toEqual([]);
  const project = loadProjectScenes('p');
  const starts = structuredClone(withScript('other'));
  starts.entities[0].scriptData.source = 'forge.dialogue.start("t")';
  saveProjectScenes({ ...project, scenes: project.scenes.map((scene) => (scene.id === 'other' ? { ...scene, data: starts as never } : scene)) }, 'p');
  expect(await conversationsInGame('other')).toEqual([{ id: 't', name: 'Talk t' }]);
  // All of them could go out with a scene that cannot be read.
  setSceneDispatcher(() => ({ success: false }));
  expect((await conversationsInGame()).map(({ id }) => id)).toEqual(['t', 'draft']);
});

it('is not known when the scene cannot be read', async () => {
  setSceneDispatcher(() => ({ success: false }));
  expect(await missingFromGame()).toBeNull();
  vi.spyOn(console, 'error').mockImplementationOnce(() => {});
  for (const key of Object.keys(localStorage)) localStorage.setItem(key, '{');
  expect(await missingFromGame('other')).toBeNull();
});
