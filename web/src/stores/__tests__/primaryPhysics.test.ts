import { afterEach, describe, expect, it } from 'vitest';
import type { PhysicsData } from '../slices/types';
import { useEditorStore } from '../editorStore';

const ground = { bodyType: 'fixed' } as PhysicsData;

// The engine only speaks of an object that has physics. For any other one the Inspector went on
// showing the settings of the object before, "Enabled" included, and wrote them to it.
describe('the physics of the selected object (#10729)', () => {
  afterEach(() => { useEditorStore.setState(useEditorStore.getInitialState()); });

  it.each<[string, () => void]>([
    ['another object is selected in the editor', () => useEditorStore.getState().selectEntity('ball', 'replace')],
    ['the engine reports another selection', () => useEditorStore.getState().setSelection(['ball'], 'ball', 'Ball')],
    ['nothing is selected', () => useEditorStore.getState().clearSelection()],
  ])('is forgotten when %s', (_name, select) => {
    useEditorStore.setState({ primaryId: 'ground', primaryPhysics: ground, physicsEnabled: true });
    select();
    expect(useEditorStore.getState().primaryPhysics).toBeNull();
    expect(useEditorStore.getState().physicsEnabled).toBe(false);
  });

  it('stays when the same object is selected again', () => {
    useEditorStore.setState({ primaryId: 'ground', primaryPhysics: ground, physicsEnabled: true });
    useEditorStore.getState().setSelection(['ground', 'ball'], 'ground', 'Ground');
    expect(useEditorStore.getState().primaryPhysics).toBe(ground);
    expect(useEditorStore.getState().physicsEnabled).toBe(true);
  });
});
