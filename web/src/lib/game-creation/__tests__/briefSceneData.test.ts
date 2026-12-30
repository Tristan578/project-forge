/** @vitest-environment jsdom */
/** The game brief in scene data, and in files that are opened (idea.FR-1.OP-01, #10176). */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { showPersistentError, showPersistentInfo } from '@/lib/toast';
import { applyBriefToSceneData, foldBriefIntoSceneJson, readBriefFromSceneData, takeBriefFromFile } from '../briefSceneData';
import { useBriefStore } from '../briefStore';
import fixture from '../__fixtures__/idea-score3-v1-win.json';

vi.mock('@/lib/toast', () => ({ showPersistentError: vi.fn(), showPersistentInfo: vi.fn() }));

const s = () => useBriefStore.getState();
const file = (gameBrief: unknown) => JSON.stringify({ entities: [], gameBrief });
const NEWER = { ...fixture, briefVersion: 2 };

beforeEach(() => {
  vi.clearAllMocks();
  s().hydrate(undefined);
});

describe('in scene data', () => {
  it('is added under one key, and taken out again', () => {
    const scene = { entities: [] };
    const saved = applyBriefToSceneData(scene, fixture);
    expect(readBriefFromSceneData(saved)).toEqual({ brief: fixture, stored: fixture });
    expect(applyBriefToSceneData(saved, null)).toEqual(scene);
    expect(foldBriefIntoSceneJson('[1]', fixture)).toBe('[1]');
    expect(foldBriefIntoSceneJson('{', fixture)).toBe('{');
  });

  it.each([null, 'x', {}, { gameBrief: null }])('is not there: %j', (scene) => {
    expect(readBriefFromSceneData(scene)).toBeNull();
  });

  it.each([NEWER, 'x', { title: 1 }])('is handed back as it is when it cannot be read: %j', (stored) => {
    expect(readBriefFromSceneData({ gameBrief: stored })).toEqual({ brief: null, stored });
  });
});

describe('in a file that is opened', () => {
  it('leaves the brief of the project alone when it has none', () => {
    s().createBrief(fixture);
    takeBriefFromFile('{"entities":[]}');
    expect(s().brief).toEqual(fixture);
  });

  it('takes the place of the project\'s, and says that one undo brings that back', () => {
    s().createBrief(fixture);
    takeBriefFromFile(file({ ...fixture, title: 'Other' }));
    expect(s().brief?.title).toBe('Other');
    expect(showPersistentInfo).toHaveBeenCalledOnce();
    s().undo();
    expect(s().brief).toEqual(fixture);
  });

  it('says nothing when it is the same one', () => {
    s().createBrief(fixture);
    takeBriefFromFile(file(fixture));
    expect(showPersistentInfo).not.toHaveBeenCalled();
  });

  it('is kept for saving when it cannot be read and the project has none', () => {
    takeBriefFromFile(file(NEWER));
    expect(s().serialize()).toEqual(NEWER);
    expect(showPersistentError).toHaveBeenCalledOnce();
  });

  it('changes nothing when it, or the one of the project, cannot be read', () => {
    s().createBrief(fixture);
    takeBriefFromFile(file(NEWER));
    expect(s().serialize()).toEqual(fixture);
    s().hydrate(NEWER);
    takeBriefFromFile(file(fixture));
    expect(s().serialize()).toEqual(NEWER);
    expect(showPersistentError).toHaveBeenCalledTimes(2);
  });

  it('gives way only when the author lets it go', () => {
    s().hydrate(NEWER);
    expect(s().createBrief().ok).toBe(false);
    s().discardUnreadable();
    expect(s().createBrief(fixture).ok).toBe(true);
    expect(s().serialize()).toEqual(fixture);
  });
});
