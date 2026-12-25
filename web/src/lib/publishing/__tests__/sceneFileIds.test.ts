// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { toPlayerScene } from '@/lib/security/sceneForOthers';
import { filesNamedIn, idsForVisitors } from '../sceneFileIds';

const [first, second, listed, scripted] = Array.from({ length: 4 }, () => crypto.randomUUID());
const saved = {
  assets: { [first]: { name: 'a.png' }, [listed]: { name: 'unused.png' } },
  entities: [{ materialData: { baseColorTexture: first } }, { scriptData: { source: `play("${scripted.toUpperCase()}")` } }],
};
const level = { assets: { [second]: { name: 'b.png' }, [first]: { name: 'other name.png' } }, entities: [{ materialData: { baseColorTexture: second } }] };

it('collects the files of all scenes of a game, or finds those of one', () => {
  expect(idsForVisitors([saved, level])).toEqual(new Set([first, scripted, second]));
  expect(idsForVisitors([level])).toEqual(new Set([second]));
  expect(idsForVisitors([])).toEqual(new Set());
  expect(filesNamedIn([saved, level])).toEqual(new Map([[first, 'a.png'], [listed, 'unused.png'], [second, 'b.png']]));
});

// The page has only what `toPlayerScene` left. It must find what publishing found.
it('finds the same in the scene that a visitor gets', () => {
  expect(idsForVisitors([toPlayerScene(saved)])).toEqual(idsForVisitors([saved]));
  expect(filesNamedIn([toPlayerScene(saved)]).size).toBe(0);
});

it('works in the browser', () => {
  const source = readFileSync(fileURLToPath(new URL('../sceneFileIds.ts', import.meta.url)), 'utf8');
  expect(source).not.toMatch(/server-only|from 'node:|@\/lib\/db/);
});
