import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS } from '../constants';
import { save } from '../lib/saveScene';

type Store = typeof useEditorStore;
interface SavedEntity { entityId: string; parentId: string | null; transform: { position: number[] } }

const soon = { timeout: E2E_TIMEOUT_INTERACTION_MS };

/** Parent and children of each of `ids`, as the hierarchy panel shows them. */
const graph = (page: Page, ids: string[]) => page.evaluate((wanted) => {
  const { nodes } = (window.__EDITOR_STORE as Store).getState().sceneGraph;
  return wanted.map((id) => (Object.hasOwn(nodes, id) ? { parentId: nodes[id].parentId, children: nodes[id].children } : null));
}, ids);

// #10608. The bridge passes the hierarchy to the engine and tells the history that a
// game is running. No native test compiles it.
test('Stop puts back what a script deleted, in its place, and leaves the undo history alone @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  const ids = await page.evaluate(() => {
    const { spawnEntity, setCompletionMode } = (window.__EDITOR_STORE as Store).getState();
    // Without a goal, Play refuses a scene that is not a sandbox.
    if (!setCompletionMode('sandbox').ok) throw new Error('The scene did not become a sandbox');
    return (['Table', 'Lamp', 'Book', 'Vandal'] as const).map((name, i) => {
      const id = spawnEntity('cube', name, [i + 1, 2, 3]);
      if (!id) throw new Error(`The engine did not spawn ${name}`);
      return id;
    });
  });
  const [table, lamp, book] = ids;
  await expect.poll(async () => (await graph(page, ids)).every(Boolean), soon).toBe(true);
  await page.evaluate(([parent, first, second]) => {
    const { reparentEntity } = (window.__EDITOR_STORE as Store).getState();
    reparentEntity(first, parent);
    reparentEntity(second, parent);
  }, ids);
  const whole = [
    { parentId: null, children: [lamp, book] },
    { parentId: table, children: [] },
    { parentId: table, children: [] },
    { parentId: null, children: [] },
  ];
  await expect.poll(() => graph(page, ids), soon).toEqual(whole);
  // After the moves are done: steps of one frame are recorded in the order of the systems.
  await page.evaluate(([, first, , script]) => {
    (window.__EDITOR_STORE as Store).getState().setScript(script, `let done = false; function onUpdate() { if (!done) { done = true; forge.destroy('${first}'); } }`, true);
  }, ids);
  const positions = async () => {
    const { entities } = JSON.parse(await save(page)) as { entities: SavedEntity[] };
    return ids.map((id) => entities.find(({ entityId }) => entityId === id)?.transform.position);
  };
  const history = () => page.evaluate(() => {
    const { canUndo, canRedo, undoDescription } = (window.__EDITOR_STORE as Store).getState();
    return { canUndo, canRedo, undoDescription };
  });
  await expect.poll(async () => (await history()).undoDescription, soon).toContain('Script');
  const before = { positions: await positions(), history: await history() };

  expect(await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().play()), 'Play was refused').toBe(true);
  await expect.poll(async () => (await graph(page, [lamp]))[0], soon).toBeNull();
  await page.evaluate(() => { (window.__EDITOR_STORE as Store).getState().stop(); });

  await expect.poll(() => graph(page, ids), soon).toEqual(whole);
  expect(await positions()).toEqual(before.positions);
  expect(await history()).toEqual(before.history);

  // An extra step can have the same description. Under the script are the two moves.
  await page.evaluate(() => { (window.__EDITOR_STORE as Store).getState().undo(); });
  await expect.poll(async () => (await history()).undoDescription, soon).toBe('Move 2 objects in the hierarchy');
});

// #10616 and #10641. The order of the systems is in the bridge, which no native test compiles.
test('Stop keeps an edit that was sent with Play, and leaves nothing of a falling, switching game @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  const ids = await page.evaluate(() => {
    const { spawnEntity, setCompletionMode } = (window.__EDITOR_STORE as Store).getState();
    if (!setCompletionMode('sandbox').ok) throw new Error('The scene did not become a sandbox');
    return (['Crate', 'Rock'] as const).map((name, i) => {
      const id = spawnEntity('cube', name, [i + 1.1, 20.7, 3.3]);
      if (!id) throw new Error(`The engine did not spawn ${name}`);
      return id;
    });
  });
  const [crate, rock] = ids;
  await expect.poll(async () => (await graph(page, ids)).every(Boolean), soon).toBe(true);
  await page.evaluate(([first, second]) => {
    const { setScript, togglePhysics } = (window.__EDITOR_STORE as Store).getState();
    togglePhysics(second, true);
    setScript(first, `let told = false;
      function onUpdate() {
        forge.physics2d.setEnabled('${first}', false);
        if (!told && forge.getTransform('${second}')?.position[1] < 20) { told = true; forge.log('Rock fell'); }
      }`, true);
  }, ids);

  interface Saved { entityId: string; transform: unknown; physicsEnabled?: boolean; physics2dEnabled?: boolean; physics2dData?: { mass: number } }
  const entities = async () => (JSON.parse(await save(page)) as { entities: Saved[] }).entities;
  const poses = async () => Object.fromEntries((await entities()).map(({ entityId, transform }) => [entityId, transform]));
  await expect.poll(async () => (await entities()).find(({ entityId }) => entityId === rock)?.physicsEnabled, soon).toBe(true);
  const before = await poses();
  const mode = () => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().engineMode);
  const switchedOn = () => page.evaluate((id) => (window.__EDITOR_STORE as Store).getState().physics2dEnabled[id], crate);
  const falls = () => page.evaluate(() =>
    (window.__EDITOR_STORE as Store).getState().scriptLogs.filter(({ message }) => message === 'Rock fell').length);

  for (const [round, mass] of [3, 5, 7].entries()) {
    expect(await page.evaluate(([id, value]) => {
      const { setPhysics2d, play } = (window.__EDITOR_STORE as Store).getState();
      setPhysics2d(id, {
        bodyType: 'dynamic', colliderShape: 'box', size: [1, 1], radius: 0.5, vertices: [], mass: value, friction: 0.5,
        restitution: 0, gravityScale: 1, isSensor: false, lockRotation: false, continuousDetection: false,
        oneWayPlatform: false, surfaceVelocity: [0, 0],
      }, true);
      return play();
    }, [crate, mass] as const), 'Play was refused').toBe(true);
    await expect.poll(mode, soon).toBe('play');
    // The engine reports that the script's command took effect.
    await expect.poll(switchedOn, soon).toBe(false);
    await expect.poll(falls, soon).toBe(round + 1);
    // One more, in the very frame of Stop.
    await page.evaluate((id) => {
      const { togglePhysics2d, stop } = (window.__EDITOR_STORE as Store).getState();
      togglePhysics2d(id, false);
      stop();
    }, crate);
    await expect.poll(mode, soon).toBe('edit');
    const { physics2dEnabled, physics2dData } = (await entities()).find(({ entityId }) => entityId === crate)!;
    expect({ physics2dEnabled, mass: physics2dData?.mass }).toEqual({ physics2dEnabled: true, mass });
    await expect.poll(switchedOn, soon).toBe(true);
    // To the last digit: a small step after each Stop would add up, and be saved.
    expect(await poses()).toEqual(before);
  }
});
