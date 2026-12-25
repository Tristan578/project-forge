import { describe, expect, it } from 'vitest';
import { describeNewGameIn, dimensionForChat, dimensionFromDescription, type OpenProject } from '../gameDimension';

describe('dimensionFromDescription (#10149)', () => {
  it.each([
    ['', '3d'],
    ['a quiet forest walk', '3d'],
    ['a 2D fighting game', '2d'],
    ['a space platformer with lasers', '2d'],
    ['Side-scroller with cats', '2d'],
    ['a sidescrolling adventure', '2d'],
    ['a top-down zelda', '2d'],
    ['top down racing', '2d'],
    ['a 3D platformer', '3d'],
    ['a first-person game with a top-down map', '3d'],
    ['a 2D game that looks like 3D', '2d'],
    ['collect 12dollars on oil platforms', '3d'],
  ])('%s -> %s', (text, dimension) => {
    expect(dimensionFromDescription(text)).toBe(dimension);
  });
});

const project = (names: string[], more: Partial<OpenProject> = {}): OpenProject => ({
  projectType: '3d', sceneModified: false, openSceneModified: false,
  sceneGraph: { nodes: Object.fromEntries(names.map((name) => [name, { name }])) }, ...more,
});
const EMPTY = ['Main Camera'];
const FULL = ['Main Camera', 'Rock'];

describe('dimensionForChat', () => {
  it.each<[string, OpenProject, string]>([
    ['a platformer', project(EMPTY), '2d'],
    ['a racing game', project(EMPTY, { projectType: '2d' }), '2d'],
    ['a platformer', project(FULL), '3d'],
    ['a 2D platformer', project(FULL), '2d'],
    ['a 3D platformer', project(FULL, { projectType: '2d' }), '3d'],
  ])('%s', (text, open, dimension) => {
    expect(dimensionForChat(text, open)).toBe(dimension);
  });
});

describe('describeNewGameIn', () => {
  it('has nothing to say about an empty project, or one of the same kind that is saved', () => {
    expect(describeNewGameIn(project(EMPTY, { sceneModified: true }), '2d')).toBeNull();
    expect(describeNewGameIn(project(FULL), '3d')).toBeNull();
  });

  it('says that the open scene keeps its kind', () => {
    expect(describeNewGameIn(project(FULL), '2d')).toBe(
      'The scene that is open now is 3D. The 2D game gets a scene of its own in this project, and the open one stays 3D.',
    );
  });

  it.each(['sceneModified', 'openSceneModified'] as const)('asks for a save when %s', (flag) => {
    expect(describeNewGameIn(project(FULL, { [flag]: true }), '3d')).toMatch(/^Save the project before you build/);
  });
});
