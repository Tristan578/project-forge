import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_SCRIPT_SOURCE_BYTES, readSceneScripts } from '../sceneScripts';

const on = (source: unknown) => ({ source, enabled: true });
const read = (...entities: unknown[]) => readSceneScripts({ entities });

describe('readSceneScripts', () => {
  it('returns every script that is on, with its entity, in order', () => {
    expect(read(
      { entityId: 'b', scriptData: on('b()') },
      { entityId: 'plain' },
      { entityId: 'off', scriptData: { source: 'off()', enabled: false } },
      { entityId: 'a', scriptData: { ...on('a()'), template: 'jump' } },
    )).toEqual({ scripts: [{ entityId: 'b', source: 'b()' }, { entityId: 'a', source: 'a()' }], tooLarge: [] });
  });

  it.each([null, undefined, 'text', 7, [], {}, { entities: null }, { entities: { a: 1 } }])('finds none in %j', (scene) => {
    expect(readSceneScripts(scene)).toEqual({ scripts: [], tooLarge: [] });
  });

  it('skips entries that are malformed, and keeps the rest', () => {
    const good = { entityId: 'good', scriptData: on('good()') };
    expect(read(
      null, 'x', ['list', on('x()')], { scriptData: on('x()') }, { entityId: 5, scriptData: on('x()') }, { entityId: '', scriptData: on('x()') },
      { entityId: 'a', scriptData: null }, { entityId: 'b', scriptData: ['x()', true] }, { entityId: 'c', scriptData: on(5) },
      { entityId: 'd', scriptData: { source: 'x()' } }, { entityId: 'e', scriptData: { source: 'x()', enabled: 'true' } },
      ...['__proto__', 'constructor', 'prototype'].map((entityId) => ({ entityId, scriptData: on('x()') })),
      good,
    ).scripts).toEqual([{ entityId: 'good', source: 'good()' }]);
  });

  it('counts the last entity with an id, also when its script is off', () => {
    const twice = (second: unknown) => read({ entityId: 'a', scriptData: on('1') }, { entityId: 'a', scriptData: second }).scripts;
    expect(twice(on('2'))).toEqual([{ entityId: 'a', source: '2' }]);
    expect(twice({ source: '2', enabled: false })).toEqual([]);
  });

  it('applies the size limit of the worker, in bytes, and says which are too large', () => {
    const { scripts, tooLarge } = read(
      { entityId: 'fits', scriptData: on('x'.repeat(MAX_SCRIPT_SOURCE_BYTES)) },
      { entityId: 'long', scriptData: on('x'.repeat(MAX_SCRIPT_SOURCE_BYTES + 1)) },
      { entityId: 'wide', scriptData: on('\u00e9'.repeat(MAX_SCRIPT_SOURCE_BYTES / 2 + 1)) },
    );
    expect(scripts.map(({ entityId }) => entityId)).toEqual(['fits']);
    expect(tooLarge).toEqual(['long', 'wide']);
  });

  it('has the same limit as the worker', () => {
    const worker = readFileSync(path.join(__dirname, '..', 'scriptWorker.ts'), 'utf8');
    const [, kib] = /^const MAX_SCRIPT_SOURCE_BYTES = (\d+) \* 1024;$/m.exec(worker) ?? [];
    expect(Number(kib) * 1024).toBe(MAX_SCRIPT_SOURCE_BYTES);
  });
});
