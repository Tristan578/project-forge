// @vitest-environment jsdom
/** The ends of a save that no server causes. What a server answers is in `cloudScenes.db.test.tsx`. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SCENE_EXPORTED_EVENT } from '@/lib/engine/sceneExportWire';
import { useEditorStore } from '@/stores/editorStore';
import { autoSaveKey, keepRecoveryCopy, saveAutoSaveEntry } from '@/lib/storage/autoSave';
import { saveSceneToCloud } from '../cloudSave';
import { saveOpenProject } from '../saveOpenProject';

const stored = vi.hoisted(() => new Map<string, string>());
vi.mock('@/lib/storage/indexedDBFallback', () => ({
  saveToIndexedDB: async (key: string, value: string) => { stored.set(key, value); return true; },
  loadFromIndexedDB: async (key: string) => stored.get(key) ?? null,
  deleteFromIndexedDB: async (key: string) => { stored.delete(key); },
}));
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

it.each([
  ['drops the recovery copy that this tab kept, whatever its clock says', '{}', true, false, false],
  ['drops it when an object was selected since, which changes only the order', '{"entities":[{"entityId":"b"},{"entityId":"a"}]}', true, false, false],
  ['keeps the copy of another tab', '{"entities":[]}', false, false, true],
  ['keeps it when the scene was edited meanwhile', '{}', true, true, true],
])('%s', async (_what, sceneJson, isOwn, isEdited, isLeft) => {
  vi.useFakeTimers({ now: new Date('2099-01-01T00:00:00.000Z') });
  stored.clear();
  keepRecoveryCopy(sceneJson, 'S', { projectId: 'p', sceneModified: true, autoSaveEnabled: true }, false);
  if (!isOwn) await saveAutoSaveEntry({ projectId: 'p', sceneJson, sceneName: 'S', savedAt: '2099-01-01T00:00:01.000Z' });
  expect(stored.has(autoSaveKey('p'))).toBe(true);
  vi.mocked(saveSceneToCloud).mockImplementation(async () => {
    if (isEdited) useEditorStore.setState({ sceneModified: true });
    return { ok: true, savedAt: '2026-01-01T00:00:00.000Z' };
  });
  useEditorStore.setState({ sceneModified: false });
  expect(await saveOpenProject({ quiet: true })).toMatchObject({ status: 'saved' });
  await vi.advanceTimersByTimeAsync(1);
  expect(stored.has(autoSaveKey('p'))).toBe(isLeft);
  useEditorStore.setState({ sceneModified: false });
});
