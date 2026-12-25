import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS } from '../constants';

type Store = typeof useEditorStore;

const soon = { timeout: E2E_TIMEOUT_INTERACTION_MS };

// #10665. The reports of the engine about a selected object are in the bridge, which no
// native test compiles: one event names the object, and one follows for each part it has.
test('a second object can get physics after one that has it was selected @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  // The engine answers commands from its first frame on, a little after it is loaded.
  await expect.poll(() => page.evaluate(() =>
    Object.keys((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes).length), soon).toBeGreaterThan(0);
  const [ground, player] = await page.evaluate(() => (['Ground', 'Player'] as const).map((name, i) => {
    const id = (window.__EDITOR_STORE as Store).getState().spawnEntity('cube', name, [i * 3, 1, 0]);
    if (!id) throw new Error(`The engine did not spawn ${name}`);
    return id;
  }));

  const select = async (id: string, mode: 'replace' | 'toggle' = 'replace') =>
    page.evaluate(([entityId, how]) => (window.__EDITOR_STORE as Store).getState()
      .selectEntity(entityId, how), [id, mode] as const);
  const inspector = () => page.evaluate(() => {
    const state = (window.__EDITOR_STORE as Store).getState();
    return {
      object: state.describedId, name: state.primaryName, physics: state.physicsEnabled,
      hasBody: state.primaryPhysics !== null, hasMaterial: state.primaryMaterial !== null,
      x: state.primaryTransform?.position[0],
    };
  });
  const shows = (id: string, name: string, physics: boolean, x: number) => expect.poll(inspector, soon)
    .toEqual({ object: id, name, physics, hasBody: physics, hasMaterial: true, x });
  const tick = (id: string) => page.evaluate((entityId) => (window.__EDITOR_STORE as Store).getState()
    .togglePhysics(entityId, true), id);

  await expect.poll(() => page.evaluate((ids) => {
    const { nodes } = (window.__EDITOR_STORE as Store).getState().sceneGraph;
    return ids.every((id) => Object.hasOwn(nodes, id));
  }, [ground, player]), soon).toBe(true);

  await select(ground);
  await shows(ground, 'Ground', false, 0);
  await tick(ground);
  await shows(ground, 'Ground', true, 0);

  await select(player);
  await shows(player, 'Player', false, 3);
  await tick(player);
  await shows(player, 'Player', true, 3);

  // Ctrl+click adds the ground and takes it away again: the player is left.
  await select(ground, 'toggle');
  await shows(ground, 'Ground', true, 0);
  await select(ground, 'toggle');
  await shows(player, 'Player', true, 3);

  // After a light, an object has its material again, and no light.
  const parts = () => page.evaluate(() => {
    const { primaryLight, primaryMaterial } = (window.__EDITOR_STORE as Store).getState();
    return { light: primaryLight !== null, material: primaryMaterial !== null };
  });
  const lamp = await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().spawnEntity('point_light', 'Lamp', [0, 5, 0]));
  if (!lamp) throw new Error('The engine did not spawn Lamp');
  await expect.poll(() => page.evaluate((id) =>
    Object.hasOwn((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes, id), lamp), soon).toBe(true);
  await select(lamp);
  await expect.poll(parts, soon).toEqual({ light: true, material: false });
  await select(player);
  await expect.poll(parts, soon).toEqual({ light: false, material: true });
});
