// @vitest-environment jsdom
/** Which scene is looked at. What is missing from it has tests in `missingWhenPublished.test.ts`. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { attachFixtureValidator, sceneFixture } from '@/lib/scenes/__tests__/sceneFixture';
import { saveProjectScenes } from '@/lib/scenes/sceneManager';
import { useDialogueStore } from '@/stores/dialogueStore';
import { useEditorStore } from '@/stores/editorStore';
import { setSceneDispatcher } from '@/stores/slices/sceneSlice';
import { missingFromGame } from '../gameContents';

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

it('is another scene as it is stored, with the conversations of the project', async () => {
  useDialogueStore.setState({ dialogueTrees: { t: { id: 't', name: 'T', startNodeId: 'n', variables: {}, nodes: [{ id: 'n', type: 'text', speaker: 'G', text: 'Hi', next: null }] } } as never });
  expect(await parts('other')).toEqual(['scripts', 'conversations']);
});

it('is not known when the scene cannot be read', async () => {
  setSceneDispatcher(() => ({ success: false }));
  expect(await missingFromGame()).toBeNull();
  vi.spyOn(console, 'error').mockImplementationOnce(() => {});
  for (const key of Object.keys(localStorage)) localStorage.setItem(key, '{');
  expect(await missingFromGame('other')).toBeNull();
});
