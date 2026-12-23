import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS } from '../constants';
import { save } from '../lib/saveScene';

type Store = typeof useEditorStore;
interface SavedScene { entities: { entityId: string }[]; audioBuses: { buses: { name: string; volume: number }[] } }

const soon = { timeout: E2E_TIMEOUT_INTERACTION_MS };

/** The whole scene file. The engine does not promise an order of the objects. */
async function stored(page: Page): Promise<SavedScene> {
  const scene = JSON.parse(await save(page)) as SavedScene;
  scene.entities.sort((a, b) => a.entityId.localeCompare(b.entityId));
  return scene;
}

const names = (page: Page) => page.evaluate(() =>
  Object.values((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes).map(({ name }) => name).sort());
const mode = (page: Page) => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().engineMode);
const act = (page: Page, name: 'stop' | 'pause') => page.evaluate((action) => {
  (window.__EDITOR_STORE as Store).getState()[action]();
}, name);

// #10615. The export is in the bridge, which no native test compiles. A wrong answer here
// replaces the creator's project with what a game did to it.
test('a save during Play and Pause stores the scene from before Play @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  const ids = await page.evaluate(() => {
    const { spawnEntity, setCompletionMode } = (window.__EDITOR_STORE as Store).getState();
    // Without a goal, Play refuses a scene that is not a sandbox.
    if (!setCompletionMode('sandbox').ok) throw new Error('The scene did not become a sandbox');
    return (['Table', 'Lamp', 'Vandal'] as const).map((name, i) => {
      const id = spawnEntity('cube', name, [i + 1, 2, 3]);
      if (!id) throw new Error(`The engine did not spawn ${name}`);
      return id;
    });
  });
  await expect.poll(() => names(page), soon).toEqual(expect.arrayContaining(['Table', 'Lamp', 'Vandal']));
  await page.evaluate(([table, lamp, vandal]) => {
    const { reparentEntity, setScript } = (window.__EDITOR_STORE as Store).getState();
    reparentEntity(lamp, table);
    setScript(vandal, `let done = false;
      function onUpdate() {
        if (done) return;
        done = true;
        forge.destroy('${lamp}');
        forge.setPosition('${table}', 50, 0, 0);
        forge.audio.setBusVolume('music', 0.05);
        forge.spawn('sphere', { name: 'Bullet', position: [0, 5, 0] });
      }`, true);
  }, ids);
  let before: SavedScene | undefined;
  await expect(async () => {
    before = await stored(page);
    expect(before.entities.find(({ entityId }) => entityId === ids[2])).toMatchObject({ scriptData: { enabled: true } });
    expect(before.entities.find(({ entityId }) => entityId === ids[1])).toMatchObject({ parentId: ids[0] });
  }).toPass(soon);

  expect(await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().play()), 'Play was refused').toBe(true);
  // The game has deleted one object and made another.
  await expect.poll(async () => {
    const now = await names(page);
    return [now.includes('Lamp'), now.includes('Bullet')];
  }, soon).toEqual([false, true]);
  await expect.poll(() => page.evaluate(() =>
    (window.__EDITOR_STORE as Store).getState().audioBuses.find(({ name }) => name === 'music')?.volume), soon).toBeCloseTo(0.05, 3);
  expect(await stored(page)).toEqual(before);

  await act(page, 'pause');
  await expect.poll(() => mode(page), soon).toBe('paused');
  expect(await stored(page)).toEqual(before);

  // Stop and the save reach the engine in the same frame.
  await page.evaluate(() => {
    const store = window.__EDITOR_STORE as Store;
    const { saveScene, stop } = store.getState();
    store.setState({
      saveScene: (requestId) => {
        store.setState({ saveScene });
        stop();
        saveScene(requestId);
      },
    });
  });
  expect(await stored(page)).toEqual(before);
  await expect.poll(() => mode(page), soon).toBe('edit');
  await expect.poll(async () => (await names(page)).includes('Bullet'), soon).toBe(false);
  expect(await stored(page)).toEqual(before);
});
