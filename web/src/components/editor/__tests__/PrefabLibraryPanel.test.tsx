/** Linked prefabs by hand (#10049), on the real store and a double of the engine.
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@/test/utils/componentTestUtils';
import { gameplayHandlers } from '@/lib/chat/handlers/gameplayHandlers';
import { prefabEngine } from '@/lib/prefabs/__tests__/prefabEngine';
import * as prefabStore from '@/lib/prefabs/prefabStore';
import { setCommandDispatcher, useEditorStore } from '@/stores/editorStore';

const said: string[] = [];
vi.mock('@/lib/toast', () => ({
  showError: (text: string) => said.push(`error: ${text}`),
  showSuccess: (text: string) => said.push(text),
}));

import { PrefabLibraryPanel } from '../PrefabLibraryPanel';

const { getPrefab, loadPrefabInstances, loadPrefabs, savePrefab } = prefabStore;
const red = [1, 0, 0, 1], blue = [0, 0, 1, 1], green = [0, 1, 0, 1];
const save = (name: string) => savePrefab(name, 'mine', '', {
  entityType: 'cube', name,
  transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
  material: { baseColor: red, metallic: 0.5, uvRotation: 0 } as never,
});

let engine: ReturnType<typeof prefabEngine>;
beforeEach(() => {
  localStorage.clear();
  said.length = 0;
  engine = prefabEngine();
  setCommandDispatcher((command, payload) => engine.dispatchCommand(command, payload));
  useEditorStore.setState({ engineMode: 'edit', primaryId: null });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const button = (name: string) => screen.getByRole('button', { name });
const pick = (label: string | RegExp, id: string) => { fireEvent.change(screen.getByLabelText(label), { target: { value: id } }); };
const click = async (name: string) => {
  const before = said.length;
  fireEvent.click(button(name));
  await waitFor(() => { expect(said.length).toBe(before + 1); });
  await waitFor(() => { expect(button(name)).toBeEnabled(); });
  return said[before];
};
const color = (id: string | undefined) => engine.get(id!)!.material!.baseColor;

describe('linked prefabs by hand', () => {
  it('places, shows what was changed on an instance, and updates the others from the selected object', async () => {
    const crate = save('Crate');
    render(<PrefabLibraryPanel />);
    pick('Prefab', crate.id);
    expect(await screen.findByText('No linked instance of this prefab.')).toBeInTheDocument();
    for (let i = 0; i < 3; i += 1) expect(await click('Place linked')).toBe('Placed Crate. It follows the prefab.');
    await waitFor(() => { expect(screen.getAllByText('follows the prefab')).toHaveLength(3); });

    const [model, painted, plain] = loadPrefabInstances().map(({ entityId }) => entityId!);
    engine.edit(painted, { material: { baseColor: green } });
    engine.edit(model, { material: { baseColor: blue } });
    // What the engine tells the store after an edit.
    act(() => { useEditorStore.getState().setHistoryState(true, false, 'Material Change', null); });
    expect(await screen.findAllByText('own: material')).toHaveLength(2);

    expect(button('Update from selected')).toBeDisabled();
    act(() => { useEditorStore.setState({ primaryId: model }); });
    expect(await click('Update from selected')).toBe('Crate is like the selected object now. Updated 1 of 3 instances. 1 instance kept what was changed on it.');
    expect([model, painted, plain].map(color)).toEqual([blue, green, blue]);
    await waitFor(() => { expect(screen.getAllByText('own: material')).toHaveLength(1); });

    fireEvent.click(screen.getByText('own: material'));
    expect(engine.dispatchCommand).toHaveBeenCalledWith('select_entity', { entityId: painted, mode: 'replace' });
  });

  it('nests, adds it to the instances, and refuses a circle by name without a change', async () => {
    const [a, b] = [save('Post'), save('Lamp')];
    render(<PrefabLibraryPanel />);
    pick('Prefab', a.id);
    await click('Place linked');
    pick(/^Nest inside/, b.id);
    expect(await click('Nest')).toBe('Lamp is in Post. Update the instances to add it to them.');
    expect(await click('Update instances')).toBe('Updated 0 of 1 instance. Added 1 nested object.');
    expect(engine.all()).toHaveLength(2);

    pick('Prefab', b.id);
    pick(/^Nest inside/, a.id);
    const before = loadPrefabs();
    expect(await click('Nest')).toBe('error: A prefab cannot contain itself: Lamp → Post → Lamp');
    expect(loadPrefabs()).toEqual(before);
    expect(engine.all()).toHaveLength(2);
  });

  it('says why nothing happens, and leaves a built-in prefab as it is', async () => {
    render(<PrefabLibraryPanel />);
    pick('Prefab', 'builtin_physics_crate');
    expect(screen.getByText(/built-in prefab cannot be changed/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Nest' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Update from selected' })).toBeNull();
    expect(await click('Update instances')).toBe('No instance is in the scene.');
    act(() => { useEditorStore.setState({ engineMode: 'play' }); });
    expect(await click('Place linked')).toBe('error: A game is running. Stop it first.');
    expect(engine.all()).toEqual([]);
  });

  it('follows the library when the assistant changes it', async () => {
    const crate = save('Crate');
    render(<PrefabLibraryPanel />);
    act(() => { save('Barrel'); });
    expect(screen.getAllByRole('option', { name: 'Barrel (mine)' }).length).toBeGreaterThan(0);
    pick('Prefab', crate.id);
    act(() => { prefabStore.deletePrefab(crate.id); });
    expect(screen.getByLabelText('Prefab')).not.toHaveValue(crate.id);
  });
});

/** The same steps, once by hand and once by the assistant, end the same. */
it('does what the assistant does', async () => {
  const outcome = async (byHand: boolean) => {
    localStorage.clear();
    engine = prefabEngine();
    const [post, lamp] = [save('Post'), save('Lamp')];
    const ask = (name: string, args: Record<string, unknown>) =>
      gameplayHandlers[name](args, { store: useEditorStore.getState(), dispatchCommand: engine.dispatchCommand });
    if (byHand) { render(<PrefabLibraryPanel />); pick('Prefab', post.id); }
    const place = () => byHand ? click('Place linked') : ask('create_prefab_instance', { prefabId: post.id });
    await place();
    await place();
    const [first, second] = loadPrefabInstances().map(({ entityId }) => entityId!);
    engine.edit(first, { material: { baseColor: green } });
    engine.edit(second, { script: { source: 'let a = 1;', enabled: true } });
    if (byHand) {
      pick(/^Nest inside/, lamp.id);
      await click('Nest');
      act(() => { useEditorStore.setState({ primaryId: second }); });
      await click('Update from selected');
    } else {
      await ask('nest_prefab', { parentPrefabId: post.id, childPrefabId: lamp.id });
      await ask('apply_prefab_to_instances', { prefabId: post.id, fromEntityId: second });
    }
    cleanup();
    const nameOf = (id: string | undefined) => (id === first ? 'first' : id === second ? 'second' : id && 'nested');
    return {
      objects: engine.all().map(({ parentId, ...object }) => ({ ...object, in: nameOf(parentId) })),
      links: loadPrefabInstances().map(({ entityId, overrides, followed }) => ({ of: nameOf(entityId), overrides, followed })),
      prefab: getPrefab(post.id)!.snapshot,
      nested: getPrefab(post.id)!.children!.map(({ prefabId }) => prefabId === lamp.id),
      steps: engine.writes().map(({ label, objects }) => [label, objects.length]),
    };
  };
  const byHand = await outcome(true);
  expect(byHand).toEqual(await outcome(false));
  expect(byHand.objects.map((object) => [object.name, object.in, object.script?.source])).toEqual([
    ['Post', undefined, 'let a = 1;'], ['Post', undefined, 'let a = 1;'], ['Lamp', 'first', undefined], ['Lamp', 'second', undefined],
  ]);
  expect(byHand.links[0].overrides).toMatchObject({ material: { baseColor: green } });
});
