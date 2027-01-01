/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createInitialProject, loadProjectScenes, saveOpenedProjectScenes, type ProjectScenes } from '@/lib/scenes/sceneManager';
import { deleteAutoSaveEntry, loadAutoSaveEntry, type AutoSaveEntry } from '@/lib/storage/autoSave';
import { writeNote } from '../cloudScenes';
import { forgetBuiltScenes } from '../leftBuild';

vi.mock('@/lib/storage/autoSave', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/storage/autoSave')>()),
  loadAutoSaveEntry: vi.fn(async () => null),
  deleteAutoSaveEntry: vi.fn(async () => {}),
}));

const P = 'p1';
let mine: string;

/** The person's own scene, another one of theirs, and the two that the build made. */
function buildInto(activeSceneId: string) {
  const list: ProjectScenes = createInitialProject();
  mine = list.scenes[0].id;
  const more = ['other', 'half-1', 'half-2'].map((id) => ({ ...list.scenes[0], id, name: id, isStartScene: false }));
  saveOpenedProjectScenes({ ...list, scenes: [...list.scenes, ...more], activeSceneId: activeSceneId || mine }, P);
}
const ids = () => loadProjectScenes(P).scenes.map(({ id }) => id);
const copyOf = (sceneId: string) => vi.mocked(loadAutoSaveEntry).mockResolvedValue(
  { projectId: P, sceneName: 'x', savedAt: '2026-12-24T00:00:00Z', sceneJson: JSON.stringify({ sceneId }) } satisfies AutoSaveEntry,
);

describe('forgetBuiltScenes (#10663)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.mocked(loadAutoSaveEntry).mockResolvedValue(null);
  });

  it('takes out what the build made, and goes back to the scene from before', () => {
    buildInto('half-2');
    forgetBuiltScenes(P, ['half-1', 'half-2'], mine);
    expect(ids()).toEqual([mine, 'other']);
    expect(loadProjectScenes(P).activeSceneId).toBe(mine);
  });

  it('leaves the open scene alone when it is one of the person', () => {
    buildInto('other');
    forgetBuiltScenes(P, ['half-1', 'half-2'], mine);
    expect(loadProjectScenes(P).activeSceneId).toBe('other');
  });

  it('keeps a scene that the person has saved to the cloud meanwhile, and its recovery copy', async () => {
    buildInto('half-2');
    writeNote(P, { versions: { 'half-2': 'v1' } });
    copyOf('half-2');
    forgetBuiltScenes(P, ['half-1', 'half-2'], mine);
    expect(ids()).toEqual([mine, 'other', 'half-2']);
    await vi.waitFor(() => expect(loadAutoSaveEntry).toHaveBeenCalled());
    expect(deleteAutoSaveEntry).not.toHaveBeenCalled();
  });

  it('drops the recovery copy of a half scene, and no other', async () => {
    buildInto('half-2');
    copyOf('half-2');
    forgetBuiltScenes(P, ['half-1', 'half-2'], mine);
    await vi.waitFor(() => expect(deleteAutoSaveEntry).toHaveBeenCalledExactlyOnceWith(P));
    vi.clearAllMocks();
    buildInto('half-2');
    copyOf(mine);
    forgetBuiltScenes(P, ['half-1', 'half-2'], mine);
    await vi.waitFor(() => expect(loadAutoSaveEntry).toHaveBeenCalled());
    await Promise.resolve();
    expect(deleteAutoSaveEntry).not.toHaveBeenCalled();
  });

  it('does not keep the person from leaving when the list cannot be read', () => {
    buildInto('half-2');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    expect(() => forgetBuiltScenes(P, ['half-1'], mine)).not.toThrow();
    read.mockRestore();
  });
});
