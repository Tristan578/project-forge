// @vitest-environment jsdom
/** The ends of a save that no server causes. What a server answers is in `cloudScenes.db.test.tsx`. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SCENE_EXPORTED_EVENT } from '@/lib/engine/sceneExportWire';
import { useEditorStore } from '@/stores/editorStore';
import { saveSceneToCloud } from '../cloudSave';
import { saveOpenProject } from '../saveOpenProject';

vi.mock('../cloudSave', () => ({ saveSceneToCloud: vi.fn(), replaceNewerSave: vi.fn() }));
const answer = (requestId?: string) => window.dispatchEvent(new CustomEvent(SCENE_EXPORTED_EVENT, { detail: { json: '{}', name: 'S', requestId } }));

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  useEditorStore.setState({ projectId: 'p', sceneLoadError: null, cloudSaveStatus: 'idle', cloudModified: false, isEngineAttached: () => true, saveToCloud: answer });
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

it('fails when the engine cannot be asked', async () => {
  useEditorStore.setState({ saveToCloud: () => { throw new Error('trap'); } });
  expect(await saveOpenProject({ quiet: true })).toMatchObject({ status: 'failed', message: expect.stringContaining('could not hand over the scene') });
});

it('fails when storing breaks off, and the project counts as unsaved', async () => {
  vi.mocked(saveSceneToCloud).mockRejectedValue(new Error('x'));
  expect(await saveOpenProject({ quiet: true })).toMatchObject({ status: 'failed' });
  expect(useEditorStore.getState()).toMatchObject({ cloudSaveStatus: 'error', cloudModified: true });
});

it('fails when the engine does not answer', async () => {
  vi.useFakeTimers();
  useEditorStore.setState({ saveToCloud: () => {} });
  const outcome = saveOpenProject({ quiet: true });
  vi.advanceTimersByTime(15_000);
  expect(await outcome).toMatchObject({ status: 'failed', message: expect.stringContaining('did not hand over') });
});
