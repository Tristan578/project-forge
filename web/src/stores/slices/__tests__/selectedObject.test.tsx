// @vitest-environment jsdom
/**
 * What the Inspector says about the selected object must belong to that object, also
 * when it has none of it (#10665). Driven with the events the engine sends: one for the
 * selection, then one for each component the object HAS, all in one task.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { useEditorStore } from '@/stores/editorStore';
import { useEngineEvents } from '@/hooks/useEngineEvents';
import { PhysicsInspector } from '@/components/editor/PhysicsInspector';
import { InspectorPanel } from '@/components/editor/InspectorPanel';
import { useComplexityStore } from '@/stores/complexitySlice';
import { unreportedObject } from '../selectedObject';

const PHYSICS = {
  bodyType: 'fixed', colliderShape: 'auto', restitution: 0.3, friction: 0.5, density: 1, gravityScale: 1,
  lockTranslationX: false, lockTranslationY: false, lockTranslationZ: false,
  lockRotationX: false, lockRotationY: false, lockRotationZ: false, isSensor: false,
};
const JOINT = {
  jointType: 'fixed', connectedEntityId: 'full', anchorSelf: [0, 0, 0], anchorOther: [0, 0, 0],
  axis: [0, 1, 0], limits: null, motor: null,
};

type EngineEvent = { type: string; payload: Record<string, unknown> };
const about = (entityId: string, type: string, payload: object): EngineEvent => ({ type, payload: { entityId, ...payload } });

/** Every report the engine can make about a selected object. */
const everyReport = (id: string): EngineEvent[] => [
  about(id, 'TRANSFORM_CHANGED', { position: [1, 2, 3], rotation: [0, 0, 0], scale: [1, 1, 1] }),
  about(id, 'MATERIAL_CHANGED', { baseColor: [1, 0, 0, 1] }),
  about(id, 'LIGHT_CHANGED', { lightType: 'point' }),
  about(id, 'PHYSICS_CHANGED', { ...PHYSICS, enabled: true }),
  about(id, 'JOINT_CHANGED', JOINT),
  about(id, 'SCRIPT_CHANGED', { script: { source: 'x', enabled: true, template: null } }),
  about(id, 'PARTICLE_CHANGED', { particle: { preset: 'fire' }, enabled: true }),
  about(id, 'SHADER_CHANGED', { data: { shaderType: 'toon' } }),
  about(id, 'ANIMATION_STATE_CHANGED', { availableClips: [{ name: 'Walk' }] }),
  about(id, 'ANIMATION_LIST_CHANGED', { availableClips: [{ name: 'Walk' }] }),
  about(id, 'ANIMATION_CLIP_CHANGED', { duration: 1, tracks: [] }),
  about(id, 'GAME_COMPONENT_CHANGED', { components: [{ type: 'collectible', value: 1, destroyOnCollect: true, pickupSoundAsset: null, rotateSpeed: 90 }] }),
];

/** The fields that describe the selected object, found in the store and not listed here. */
function selectedObjectFields(): string[] {
  const named = Object.keys(useEditorStore.getInitialState())
    .filter((key) => /^primary[A-Z]/.test(key) && key !== 'primaryId' && key !== 'primaryName');
  return [...named, 'physicsEnabled', 'particleEnabled'];
}

const values = () => {
  const state = useEditorStore.getState() as unknown as Record<string, unknown>;
  return Object.fromEntries(selectedObjectFields().map((key) => [key, state[key]]));
};

describe('the selected object', () => {
  let send: (event: EngineEvent) => void;
  const handleCommand = vi.fn(() => ({ success: true }));

  /** One frame of the engine: it says what is selected, then what that object has. */
  const engineSelects = async (id: string | null, reports: EngineEvent[]) => {
    send({ type: 'SELECTION_CHANGED', payload: { selectedIds: id ? [id] : [], primaryId: id, primaryName: id } });
    reports.forEach(send);
    await Promise.resolve();
    await Promise.resolve();
  };

  beforeEach(() => {
    useEditorStore.setState(useEditorStore.getInitialState(), true);
    handleCommand.mockClear();
    renderHook(() => useEngineEvents({
      wasmModule: {
        set_event_callback: (callback) => { send = callback as typeof send; },
        handle_command: handleCommand,
      },
    }));
  });
  afterEach(cleanup);

  const EMPTY = Object.fromEntries(selectedObjectFieldsAtStart());
  function selectedObjectFieldsAtStart(): Array<[string, unknown]> {
    const initial = useEditorStore.getInitialState() as unknown as Record<string, unknown>;
    return selectedObjectFields().map((key) => [key, initial[key]]);
  }

  it('is forgotten field by field: no field that describes it is missing from the list', () => {
    expect(Object.keys(unreportedObject(null, {})).sort()).toEqual([...selectedObjectFields(), 'describedId'].sort());
  });

  it.each([
    ['clicked in the view', () => {}],
    ['clicked in the hierarchy', () => useEditorStore.getState().selectEntity('bare', 'replace')],
  ])('shows nothing of the last object when it has none of it, %s', async (_name, click) => {
    // The real engine event hook has already attached a dispatcher. Snapshot
    // every field after that setup (not the unmounted store defaults), so any
    // subsequent attachment or unrelated state change is still caught.
    const attached = useEditorStore.getState();
    const attachmentRevision = attached.generationEngineAttachRevision;
    expect(attachmentRevision).toBe(useEditorStore.getInitialState().generationEngineAttachRevision + 1);
    const initial = Object.fromEntries(Object.entries(attached)
      .filter(([, value]) => typeof value !== 'function')
      .map(([key, value]) => [key, JSON.stringify(value)]));
    await engineSelects('full', everyReport('full'));
    for (const [key, value] of Object.entries(values())) {
      expect(value, `the first object must show its ${key}, or this test proves nothing`).not.toEqual(EMPTY[key]);
    }

    click();
    await engineSelects('bare', []);

    expect(values()).toEqual(EMPTY);
    expect(useEditorStore.getState().describedId).toBe('bare');
    // Whatever its name: nothing else in the store may still hold what the reports wrote,
    // except the records that keep a value for each object by its id.
    expect(useEditorStore.getState().generationEngineAttachRevision).toBe(attachmentRevision);
    const left = Object.entries(useEditorStore.getState())
      .filter(([key, value]) => typeof value !== 'function' && JSON.stringify(value) !== initial[key])
      .map(([key]) => key);
    expect(left.filter((key) => !/^(selectedIds|primaryId|primaryName|describedId|descriptionRevision|all[A-Z]\w+)$/.test(key))).toEqual([]);
  });

  it.each([
    ['clicked in the view', () => {}],
    ['clicked in the hierarchy', () => useEditorStore.getState().selectEntity('full', 'replace')],
  ])('shows everything it has, %s', async (_name, click) => {
    await engineSelects('bare', []);
    click();
    await engineSelects('full', everyReport('full'));
    for (const [key, value] of Object.entries(values())) expect(value, key).not.toEqual(EMPTY[key]);
  });

  it('shows what is already known about its script and game parts when the engine does not repeat it', async () => {
    everyReport('full').forEach(send);
    await engineSelects('bare', []);
    await engineSelects('full', []);
    expect(useEditorStore.getState().primaryScript?.source).toBe('x');
    expect(useEditorStore.getState().primaryGameComponents).toHaveLength(1);
  });

  it('is not changed by a report or an edit that is about another object', async () => {
    await engineSelects('bare', []);
    await Promise.all(everyReport('full').map(async (event) => send(event)));
    const store = useEditorStore.getState();
    store.updatePhysics('full', PHYSICS as Parameters<typeof store.updatePhysics>[1]);
    store.updateMaterial('full', { baseColor: [1, 0, 0, 1] } as Parameters<typeof store.updateMaterial>[1]);
    store.updateLight('full', { lightType: 'point' } as Parameters<typeof store.updateLight>[1]);
    await Promise.resolve();
    expect(values()).toEqual(EMPTY);
  });

  it('shows nothing of the last object when another is clicked during Play, which the engine does not answer', async () => {
    await engineSelects('full', everyReport('full'));
    useEditorStore.setState({ engineMode: 'play' });
    useEditorStore.getState().selectEntity('bare', 'replace');
    expect(values()).toEqual(EMPTY);
  });

  it('ignores a report that comes before the engine has answered the click', async () => {
    await engineSelects('full', everyReport('full'));
    useEditorStore.getState().selectEntity('bare', 'replace');
    const before = useEditorStore.getState().primaryPhysics;
    send(about('bare', 'PHYSICS_CHANGED', { ...PHYSICS, enabled: true }));
    await Promise.resolve();
    expect(useEditorStore.getState().describedId).toBe('full');
    // Checked here: the engine's answer below empties the fields in any case.
    expect(useEditorStore.getState().primaryPhysics).toBe(before);
    await engineSelects('bare', []);
    expect(values()).toEqual(EMPTY);
  });

  it('does not resurrect an old pre-description report after a same-task acknowledgement', async () => {
    await engineSelects('full', everyReport('full'));
    useEditorStore.getState().selectEntity('bare', 'replace');
    // Undo/authoring can report a non-selected entity before the selection emitter.
    send(about('bare', 'PHYSICS_CHANGED', { ...PHYSICS, density: 8, enabled: true }));
    await engineSelects('bare', []);
    expect(useEditorStore.getState().primaryPhysics).toBeNull();
    expect(useEditorStore.getState().physicsEnabled).toBe(false);

    useEditorStore.getState().selectEntity('full', 'replace');
    send(about('full', 'PHYSICS_CHANGED', { ...PHYSICS, density: 8, enabled: true }));
    await engineSelects('full', [about('full', 'PHYSICS_CHANGED', { ...PHYSICS, density: 2, enabled: true })]);
    expect(useEditorStore.getState().primaryPhysics?.density).toBe(2);
  });

  it('does not apply deferred reports from an earlier description of the same ID', async () => {
    await engineSelects('full', everyReport('full'));
    // Viewport selection is batched; two descriptions of B can arrive before the batch flushes.
    send({ type: 'SELECTION_CHANGED', payload: { selectedIds: ['bare'], primaryId: 'bare', primaryName: 'bare' } });
    send(about('bare', 'PHYSICS_CHANGED', { ...PHYSICS, density: 8, enabled: true }));
    send({ type: 'SELECTION_CHANGED', payload: { selectedIds: ['full'], primaryId: 'full', primaryName: 'full' } });
    await engineSelects('bare', []);
    expect(useEditorStore.getState().primaryPhysics).toBeNull();
    expect(useEditorStore.getState().physicsEnabled).toBe(false);
  });

  it('retains per-object script and game records without overwriting a pending primary buffer', async () => {
    await engineSelects('full', everyReport('full'));
    const before = useEditorStore.getState();
    before.selectEntity('bare', 'replace');
    send(about('bare', 'SCRIPT_CHANGED', { script: { source: 'bare script', enabled: true, template: null } }));
    send(about('bare', 'GAME_COMPONENT_CHANGED', { components: [{ type: 'collectible', value: 7, destroyOnCollect: true, pickupSoundAsset: null, rotateSpeed: 90 }] }));
    expect(useEditorStore.getState().primaryScript).toEqual(before.primaryScript);
    expect(useEditorStore.getState().primaryGameComponents).toEqual(before.primaryGameComponents);
    expect(useEditorStore.getState().allScripts.bare.source).toBe('bare script');
    expect(useEditorStore.getState().allGameComponents.bare).toHaveLength(1);
    await engineSelects('bare', []);
    expect(useEditorStore.getState().primaryScript?.source).toBe('bare script');
    expect(useEditorStore.getState().primaryGameComponents).toEqual(useEditorStore.getState().allGameComponents.bare);
  });

  it('keeps explicit edits to the new entity from optimistically replacing the old description', async () => {
    await engineSelects('full', everyReport('full'));
    const before = useEditorStore.getState();
    before.selectEntity('bare', 'replace');
    before.updatePhysics('bare', { ...PHYSICS, density: 7 } as Parameters<typeof before.updatePhysics>[1]);
    before.updateMaterial('bare', { baseColor: [0, 0, 1, 1] } as Parameters<typeof before.updateMaterial>[1]);
    before.updateLight('bare', { lightType: 'spot' } as Parameters<typeof before.updateLight>[1]);
    expect(useEditorStore.getState().primaryPhysics).toBe(before.primaryPhysics);
    expect(useEditorStore.getState().primaryMaterial).toBe(before.primaryMaterial);
    expect(useEditorStore.getState().primaryLight).toBe(before.primaryLight);
    expect(handleCommand).toHaveBeenCalledWith('update_physics', expect.objectContaining({ entityId: 'bare', density: 7 }));
  });

  it('renders no stale editable physics controls while waiting for the selected object', async () => {
    const level = useComplexityStore.getState().level;
    useComplexityStore.getState().setLevel('intermediate');
    try {
      const transform = (id: string) => about(id, 'TRANSFORM_CHANGED', { position: [1, 2, 3], rotation: [0, 0, 0], scale: [1, 1, 1] });
      await engineSelects('full', [transform('full'), about('full', 'PHYSICS_CHANGED', { ...PHYSICS, density: 8, enabled: true })]);
      render(<InspectorPanel />);
      expect(screen.getByLabelText(/Body Type/)).toHaveValue('fixed');
      await act(async () => { useEditorStore.getState().selectEntity('bare', 'replace'); });
      handleCommand.mockClear();
      expect(screen.queryByLabelText(/Body Type/)).toBeNull();
      expect(screen.getByRole('status')).toHaveTextContent(/waiting for engine/i);
      expect(handleCommand).not.toHaveBeenCalledWith('update_physics', expect.anything());

      await act(async () => { await engineSelects('bare', [transform('bare'), about('bare', 'PHYSICS_CHANGED', { ...PHYSICS, density: 2, enabled: true })]); });
      fireEvent.change(screen.getByLabelText(/Body Type/), { target: { value: 'dynamic' } });
      expect(handleCommand).toHaveBeenCalledWith('update_physics', expect.objectContaining({ entityId: 'bare', bodyType: 'dynamic', density: 2 }));
      expect(handleCommand).not.toHaveBeenCalledWith('update_physics', expect.objectContaining({ entityId: 'bare', density: 8 }));
    } finally {
      useComplexityStore.getState().setLevel(level);
    }
  });

  it('keeps its own name after a Ctrl+click took another object out of the selection', async () => {
    const node = (id: string, name: string) => ({ entityId: id, name, parentId: null, children: [], components: [], visible: true });
    useEditorStore.setState({
      sceneGraph: { nodes: { a: node('a', 'Ground'), b: node('b', 'Player') }, rootIds: ['a', 'b'] },
    });
    // The engine sends the name of the object that was clicked, which is no longer selected.
    send({ type: 'SELECTION_CHANGED', payload: { selectedIds: ['a'], primaryId: 'a', primaryName: 'Player' } });
    await Promise.resolve();
    expect(useEditorStore.getState().primaryName).toBe('Ground');
  });

  it('can be given physics after an object that has physics was selected', async () => {
    await engineSelects('full', everyReport('full'));
    await engineSelects('bare', []);
    render(<PhysicsInspector />);
    const box = screen.getAllByRole('checkbox')[0] as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    expect(handleCommand).toHaveBeenCalledWith('toggle_physics', { entityId: 'bare', enabled: true });
  });
});
