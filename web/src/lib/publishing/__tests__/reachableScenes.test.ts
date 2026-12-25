import { describe, expect, it } from 'vitest';
import { FORGE_TYPE_DEFINITIONS } from '@/lib/scripting/forgeTypes';
import { reachableScenes, scenesOpenedBy, type ProjectScene } from '../reachableScenes';

const names = (source: string) => {
  const opened = scenesOpenedBy(source);
  return opened === 'any' ? opened : [...opened].sort();
};

describe('what a script opens', () => {
  it.each([
    ['forge.scene.load("Two")', ['Two']],
    ["forge.scene.load('Two', { type: 'fade' }); forge . scene\n.load(`Three`)", ['Three', 'Two']],
    ['forge["scene"]["load"]("Two"); forge?.scene?.load("Three")', ['Three', 'Two']],
    ['function onUpdate() { if (won) return forge.scene.load("Two"); }\nreturn 1;', ['Two']],
    ['button.onClick = () => forge.scene.load("Two")', ['Two']],
  ])('is written there: %s', (source, expected) => expect(names(source)).toEqual(expected));

  it.each([
    'forge.scene.load("Level " + n)',
    'forge.scene.load(`Level ${n}`)',
    'forge.scene.load(next)',
    'forge.scene.load()',
    'const { load } = forge.scene; load("Two")',
    'const s = forge.scene; s.load("Two")',
    'const f = forge; f.scene.load("Two")',
    'const { scene } = forge; scene.load("Two")',
    'go(forge.scene.load); // scene',
    'forge.scene.load.call(null, "Two")',
    'forge[part].load("Two") // scene',
    'forge.scene[what]("load")',
    'const all = { forge }; all.forge.scene.load("Two")',
    'log(forge.scene.load(next), forge.scene.load("Two"))',
  ])('can be any: %s', (source) => expect(names(source)).toBe('any'));

  it.each([
    'forge.log("forge.scene.load(next)")',
    '// forge.scene.load(next)\nforge.scene.restart()',
    'forge.scene.getCurrent(); forge.scene.findByName("load")',
    'loader.scene.load(next)',
    'const x = { forge: 1, load: 2 }; x.forge; x.scene',
    'forge.asset.loadModel(url); const scene = 1',
    // It cannot run.
    'forge.scene.load(next',
  ])('is nothing: %s', (source) => expect(names(source)).toEqual([]));

  it('has one way, which is still called so', () => {
    expect(FORGE_TYPE_DEFINITIONS.match(/function load\(sceneName: string/g)).toHaveLength(1);
  });

  it('does not break on code that nests too deep', () => {
    expect(() => scenesOpenedBy(`forge.scene.load(${'('.repeat(100_000)}"Two"${')'.repeat(100_000)})`)).not.toThrow();
    expect(names(`x = ${'['.repeat(1000)}forge.scene.load("Two")${']'.repeat(1000)}`)).toEqual(['Two']);
  });
});

describe('the scenes of a game', () => {
  const scene = (name: string, scripts: string[] | null = [], projectType: ProjectScene['projectType'] = null): ProjectScene => ({ id: `id-${name}`, name, scripts, projectType });
  const load = (name: string) => `forge.scene.load("${name}")`;
  const none = { isAnyPossible: false, unknown: [], empty: [], otherDimension: [] };

  it('are only the first when no script opens another', () => {
    expect(reachableScenes('id-A', [scene('A'), scene('Draft', [load('A')])])).toEqual({ ...none, ids: ['id-A'] });
  });

  it('are found through each other, also in a circle, by name or id, and never the others', () => {
    const scenes = [scene('Draft'), scene('C', [load('A')]), scene('B', [load('id-C'), load('A')]), scene('A', [load('B')])];
    expect(reachableScenes('id-A', scenes)).toEqual({ ...none, ids: ['id-A', 'id-B', 'id-C'] });
  });

  it('are all when a script works the name out, wherever it is', () => {
    const scenes = [scene('A', [load('B')]), scene('B', ['forge.scene.load(next)']), scene('C')];
    expect(reachableScenes('id-A', scenes)).toEqual({ ...none, ids: ['id-A', 'id-B', 'id-C'], isAnyPossible: true });
  });

  it('leave out, and name, what cannot be opened', () => {
    const scenes = [scene('A', [load('Gone'), load('Gone'), load('Empty'), load('Flat'), load('B')], '3d'), scene('Empty', null), scene('Flat', [load('Behind')], '2d'), scene('Behind'), scene('B')];
    expect(reachableScenes('id-A', scenes)).toEqual({ ids: ['id-A', 'id-B'], isAnyPossible: false, unknown: ['Gone'], empty: ['Empty'], otherDimension: ['Flat'] });
  });

  it('are all when there is more code than a request can read', () => {
    const long = `${load('B')};//${'x'.repeat(500_000)}`;
    expect(reachableScenes('id-A', [scene('A', Array(5).fill(long)), scene('B'), scene('C')]).isAnyPossible).toBe(true);
  });
});
