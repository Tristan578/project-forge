import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_ELEMENT_MS } from '../constants';

type Store = typeof useEditorStore;

/** Count the graphs that the store takes from now on. */
const countGraphs = (page: Page) => page.evaluate(() => {
  const store = window.__EDITOR_STORE as Store;
  const { setFullGraph } = store.getState();
  const counter = window as unknown as { __GRAPHS?: number };
  if (counter.__GRAPHS === undefined) {
    store.setState({ setFullGraph: (graph) => { counter.__GRAPHS! += 1; setFullGraph(graph); } });
  }
  counter.__GRAPHS = 0;
});
const graphs = (page: Page) => page.evaluate(() => (window as unknown as { __GRAPHS: number }).__GRAPHS);
/** What the star beside the scene's name, and the question of "New Scene", follow. */
const isModified = (page: Page) => page.evaluate(() => {
  const { sceneModified, cloudModified } = (window.__EDITOR_STORE as Store).getState();
  return sceneModified || cloudModified;
});

/** Let the engine draw this many frames. */
const frames = (page: Page, count: number) => page.evaluate((left) => new Promise<void>((resolve) => {
  const next = () => { if ((left -= 1) < 0) resolve(); else requestAnimationFrame(next); };
  next();
}), count);

// #10628. The engine sent the whole scene in every frame, and each time the scene counted as
// changed. Only a real engine shows that it has stopped, and that no edit is missed.
test('an idle scene sends no graph, and a saved scene stays saved @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  await countGraphs(page);
  await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().spawnEntity('cube', 'Crate'));
  const crate = () => page.evaluate(() =>
    Object.values((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes).find((node) => node.name === 'Crate')?.entityId);
  await expect.poll(crate).toBeTruthy();
  const id = (await crate())!;
  await expect.poll(() => graphs(page)).toBeGreaterThan(0);
  expect(await isModified(page)).toBe(true);

  // Save as a person does. There is no project here, so the scene is downloaded.
  const saveScene = async () => {
    const download = page.waitForEvent('download');
    await page.keyboard.press('Control+s');
    await download;
    await expect.poll(() => isModified(page)).toBe(false);
  };
  await frames(page, 5);
  await saveScene();
  await countGraphs(page);
  await frames(page, 30);
  // To look at something is no change of it.
  await page.evaluate((entity) => (window.__EDITOR_STORE as Store).getState().selectEntity(entity, 'replace'), id);
  await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().primaryTransform)).toBeTruthy();
  await frames(page, 30);
  expect(await graphs(page)).toBe(0);
  expect(await isModified(page)).toBe(false);

  // An edit that the graph does not show, and one that it does.
  await page.evaluate((entity) => (window.__EDITOR_STORE as Store).getState().updateTransform(entity, 'position', [1, 0, 0]), id);
  expect(await isModified(page)).toBe(true);
  await frames(page, 5);
  expect(await graphs(page)).toBe(0);
  await saveScene();
  await page.evaluate((entity) => (window.__EDITOR_STORE as Store).getState().renameEntity(entity, 'Barrel'), id);
  await expect.poll(() => page.evaluate((entity) =>
    (window.__EDITOR_STORE as Store).getState().sceneGraph.nodes[entity]?.name, id)).toBe('Barrel');
  expect(await isModified(page)).toBe(true);
  await frames(page, 5);
  await saveScene();

  // The shortcut on the canvas goes to the engine directly.
  await page.locator('#game-canvas').focus();
  await page.keyboard.press('Delete');
  await expect.poll(() => page.evaluate((entity) => (window.__EDITOR_STORE as Store).getState().sceneGraph.nodes[entity] === undefined, id)).toBe(true);
  // The history of the engine says so, in an event of its own.
  await expect.poll(() => isModified(page)).toBe(true);
  await frames(page, 5);
  await saveScene();

  // A game changes nothing that is saved.
  // Past the question about a game that nobody can win.
  expect(await page.evaluate(() => window.__FORGE_DISPATCH?.('play', {}))).toBe(true);
  await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().engineMode)).toBe('play');
  await frames(page, 10);
  await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().stop());
  await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().engineMode)).toBe('edit');
  await frames(page, 10);
  expect(await isModified(page)).toBe(false);
});

test('a scene that is opened counts as saved, also when it is opened twice @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  await page.evaluate(() => { (window.__EDITOR_STORE as Store).getState().spawnEntity('cube', 'Crate'); });
  const crate = () => page.evaluate(() =>
    Object.values((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes).find((node) => node.name === 'Crate')?.entityId);
  await expect.poll(crate).toBeTruthy();
  await page.evaluate((id) => (window.__EDITOR_STORE as Store).getState().selectEntity(id!, 'replace'), await crate());
  await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().primaryMaterial !== null)).toBe(true);
  // "Make it shiny and publish it": the edits and the export are asked for in the same moment.
  const scene = await page.evaluate(([id, timeout]) => new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The scene export timed out')), timeout);
    window.addEventListener('forge:scene-exported', (event) => {
      clearTimeout(timer);
      resolve((event as CustomEvent<{ json: string }>).detail.json);
    }, { once: true });
    const store = (window.__EDITOR_STORE as Store).getState();
    store.updateMaterial(id, { ...store.primaryMaterial!, metallic: 0.25 });
    store.updateTransform(id, 'position', [7, 0, 0]);
    store.renameEntity(id, 'Box');
    // The component gets to the coin a frame after the coin is there. The export waits for it.
    store.addGameComponent(store.spawnEntity('sphere', 'Coin')!, { type: 'collectible', collectible: { value: 7, destroyOnCollect: true, pickupSoundAsset: null, rotateSpeed: 0 } });
    store.saveScene();
  }), [(await crate())!, E2E_TIMEOUT_ELEMENT_MS] as const);
  // The export of a frame holds the edits of that frame, on which publishing relies (#10653).
  const { entities } = JSON.parse(scene) as { entities: Array<{ name: string }> };
  expect(entities.find(({ name }) => name === 'Box')).toMatchObject({ transform: { position: [7, 0, 0] }, materialData: { metallic: 0.25 } });
  expect(entities.find(({ name }) => name === 'Coin')).toMatchObject({ gameComponents: { components: [{ type: 'collectible', value: 7 }] } });

  for (let time = 0; time < 2; time += 1) {
    await countGraphs(page);
    expect(await page.evaluate((json) => (window.__EDITOR_STORE as Store).getState().loadScene(json), scene)).toBe(true);
    // The second one has the same graph as the first, and is sent all the same.
    await expect.poll(() => graphs(page)).toBeGreaterThan(0);
    await frames(page, 30);
    const settled = await graphs(page);
    await frames(page, 30);
    expect(await graphs(page)).toBe(settled);
    expect(await isModified(page)).toBe(false);
  }
  await page.getByRole('button', { name: 'New scene' }).click();
  // The new scene is there without a question.
  await expect.poll(() => page.evaluate(() =>
    Object.values((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes).some((node) => node.name === 'Box'))).toBe(false);
  await expect(page.getByRole('dialog', { name: 'Save your changes first?' })).toHaveCount(0);
});
