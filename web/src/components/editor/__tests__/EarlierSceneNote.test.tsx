// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { OrchestratorPlan } from '@/lib/game-creation/types';
import { createInitialProject, saveOpenedProjectScenes } from '@/lib/scenes/sceneManager';
import { emptySceneFile } from '@/lib/scenes/sceneValidation';
import { useEditorStore } from '@/stores/editorStore';
import { EarlierSceneNote } from '../EarlierSceneNote';

const plan = { gdd: { scenes: [{ name: 'Cave' }] } } as unknown as OrchestratorPlan;
const rock = {
  entityId: 'r', entityType: 'cube', name: 'Rock', visible: true, parentId: null,
  transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
};

/** A project with these scenes, each with this many objects. */
function show(scenes: Record<string, number>) {
  const project = createInitialProject();
  const [first] = project.scenes;
  const list = Object.entries(scenes).map(([name, objects], index) => ({
    ...first, id: name, name, isStartScene: index === 0, data: { ...emptySceneFile(name), entities: Array.from({ length: objects }, () => rock) },
  }));
  saveOpenedProjectScenes({ ...project, scenes: list, activeSceneId: list[0].id }, 'p');
  return render(<EarlierSceneNote plan={plan} />).container.textContent;
}

describe('EarlierSceneNote (#10746)', () => {
  beforeEach(() => { localStorage.clear(); useEditorStore.setState({ projectId: 'p' }); });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); useEditorStore.setState({ projectId: null }); });

  it('says where the scene is that was open', () => {
    expect(show({ Main: 1, Cave: 3 })).toBe('Your earlier scene is in the scene list.');
  });

  it('says nothing when only the game is there, or the first scene was empty', () => {
    expect(show({ Cave: 3 })).toBe('');
    cleanup();
    expect(show({ Main: 0, Cave: 3 })).toBe('');
  });

  it('says nothing when the list cannot be read', () => {
    localStorage.setItem('forge-project-scenes:v2:project:p', '{');
    expect(render(<EarlierSceneNote plan={plan} />).container.textContent).toBe('');
  });
});
