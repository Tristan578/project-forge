// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _forgetProjectStartsInMemory, clearProjectStart, countProjectStartTry, readProjectStart, stashProjectStart,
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

  it('leaves nothing behind for an empty project', () => {
    stashProjectStart('p1', { kind: 'empty' });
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
