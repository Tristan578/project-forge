// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptySceneFile } from '@/lib/scenes/sceneValidation';
import {
  _forgetProjectStartsInMemory, clearProjectStart, countProjectStartTry, keepStartOnlyIfUnused, readProjectStart, stashProjectStart,
} from '../projectStart';

const IDEA = { kind: 'description', text: 'a space platformer with lasers', projectType: '2d' } as const;

describe('projectStart (#10149, #10150)', () => {
  beforeEach(() => {
    sessionStorage.clear();
    _forgetProjectStartsInMemory();
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('gives a choice to its own project only', () => {
    stashProjectStart('p1', IDEA);
    expect(readProjectStart('p1')).toEqual({ start: IDEA, tries: 0 });
    expect(readProjectStart('p2')).toBeNull();
  });

  it('survives a reload, and remembers that the editor has begun', () => {
    stashProjectStart('p1', { kind: 'template', templateId: 'platformer' });
    countProjectStartTry('p1');
    _forgetProjectStartsInMemory();
    expect(readProjectStart('p1')).toEqual({ start: { kind: 'template', templateId: 'platformer' }, tries: 1 });
  });

  it('is gone for good once cleared', () => {
    stashProjectStart('p1', IDEA);
    clearProjectStart('p1');
    expect(readProjectStart('p1')).toBeNull();
    _forgetProjectStartsInMemory();
    expect(readProjectStart('p1')).toBeNull();
    countProjectStartTry('p1');
    expect(readProjectStart('p1')).toBeNull();
  });

  it('removes the older copy when storage is full, so that a reload does not plan and charge again', () => {
    stashProjectStart('p1', IDEA);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    countProjectStartTry('p1');
    expect(readProjectStart('p1')?.tries).toBe(1);
    _forgetProjectStartsInMemory();
    expect(readProjectStart('p1')).toBeNull();
  });

  describe('when the project was saved since', () => {
    const fresh = emptySceneFile('Star Run', '2d');
    it.each([
      ['as it was created', fresh, true],
      ['with the objects that a new project can start with', { ...fresh, entities: [{ entityId: 'ground' }] }, true],
      ['saved by the editor, also without objects', { ...fresh, inputBindings: { actions: {}, preset: null } }, false],
      ['missing', null, false],
    ])('%s', (_what, sceneData, stays) => {
      stashProjectStart('p1', IDEA);
      keepStartOnlyIfUnused('p1', sceneData);
      expect(readProjectStart('p1') !== null).toBe(stays);
      _forgetProjectStartsInMemory();
      expect(readProjectStart('p1') !== null).toBe(stays);
    });
  });

  it('leaves nothing behind for an empty project', () => {
    stashProjectStart('p1', { kind: 'empty', projectType: '2d' });
    expect(readProjectStart('p1')).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });

  it('works without storage until the page is reloaded', () => {
    const blocked = () => { throw new DOMException('blocked', 'SecurityError'); };
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked);
    stashProjectStart('p1', IDEA);
    countProjectStartTry('p1');
    expect(readProjectStart('p1')).toEqual({ start: IDEA, tries: 1 });
    clearProjectStart('p1');
    expect(readProjectStart('p1')).toBeNull();
  });

  it.each(['{', 'null', '[]', '{"start":{"kind":"description"}}', '{"start":{"kind":"description","text":"x","projectType":"4d"}}', '{"start":{"kind":"other","text":"x"}}'])(
    'ignores a damaged entry: %s',
    (json) => {
      sessionStorage.setItem('forge-project-start:p1', json);
      expect(readProjectStart('p1')).toBeNull();
    },
  );
});
