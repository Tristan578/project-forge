import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS, E2E_TIMEOUT_NAV_MS } from '../constants';
import { save } from '../lib/saveScene';

type Store = typeof useEditorStore;
interface SavedScene {
  entities: { entityId: string; name: string; transform: { position: number[] } }[];
  audioBuses: { buses: { name: string; volume: number; effects: { effectType: string }[] }[] };
}

const soon = { timeout: E2E_TIMEOUT_INTERACTION_MS };

/** The whole scene file. The engine does not promise an order of the objects. */
async function stored(page: Page): Promise<SavedScene> {
  const scene = JSON.parse(await save(page)) as SavedScene;
  scene.entities.sort((a, b) => a.entityId.localeCompare(b.entityId));
  return scene;
}

const buses = (page: Page) => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().audioBuses
  .map(({ name, volume, effects }) => ({ name, volume: Math.round(volume * 100) / 100, effects: effects.map(({ effectType }) => effectType) })));

const names = (page: Page) => page.evaluate(() =>
  Object.values((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes).map(({ name }) => name).sort());
const mode = (page: Page) => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().engineMode);
const act = (page: Page, name: 'stop' | 'pause') => page.evaluate((action) => {
  (window.__EDITOR_STORE as Store).getState()[action]();
}, name);

const logged = (page: Page, text: string) => page.evaluate((wanted) =>
  (window.__EDITOR_STORE as Store).getState().scriptLogs.some(({ message }) => message === wanted), text);

async function play(page: Page) {
  expect(await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().play()), 'Play was refused').toBe(true);
  await expect.poll(() => mode(page), soon).toBe('play');
}

/** The next save sends this first, in the same frame: a new place for an object, if one is given, and then Play or Stop. */
const beforeNextSave = (page: Page, action: 'play' | 'stop', moved?: { id: string; to: [number, number, number] }) => page.evaluate(([name, move]) => {
  const store = window.__EDITOR_STORE as Store;
  const { saveScene, updateTransform, [name]: act } = store.getState();
  store.setState({
    saveScene: (requestId) => {
      store.setState({ saveScene });
      if (move) updateTransform(move.id, 'position', move.to);
      act();
      saveScene(requestId);
    },
  });
}, [action, moved] as const);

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
    const { reparentEntity, setScript, updateAudioBus, createAudioBus, deleteAudioBus, setBusEffects } =
      (window.__EDITOR_STORE as Store).getState();
    // What the mixer panel and the assistant call (#10627). In one frame, so in order.
    deleteAudioBus('ambient');
    createAudioBus('Dialogue', 0.5);
    setBusEffects('Dialogue', [{ effectType: 'lowpass', params: { frequency: 900, q: 1 }, enabled: true }]);
    updateAudioBus('music', { volume: 0.3 });
    updateAudioBus('music', { volume: 0.6 });
    reparentEntity(lamp, table);
    setScript(vandal, `let done = false, told = false;
      function onUpdate() {
        // The engine reports where Table is, so this proves that it moved.
        if (!told && forge.getTransform('${table}')?.position[0] > 40) { told = true; forge.log('Table moved'); }
        if (done) return;
        done = true;
        forge.log('Vandal runs');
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
  const mixer = [
    { name: 'master', volume: 1, effects: [] }, { name: 'sfx', volume: 1, effects: [] }, { name: 'music', volume: 0.6, effects: [] },
    { name: 'voice', volume: 1, effects: [] }, { name: 'Dialogue', volume: 0.5, effects: ['lowpass'] },
  ];
  expect(before?.audioBuses.buses.map(({ name, volume, effects }) => ({ name, volume, effects: effects.map(({ effectType }) => effectType) }))).toEqual(mixer);

  // An edit, Play and the save reach the engine in the same frame.
  before!.entities.find(({ entityId }) => entityId === ids[2])!.transform.position = [9, 2, 3];
  await beforeNextSave(page, 'play', { id: ids[2], to: [9, 2, 3] });
  expect(await stored(page)).toEqual(before);
  await expect.poll(() => mode(page), soon).toBe('play');
  // First whether the script runs at all, and then what the engine tells of it.
  await expect.poll(() => logged(page, 'Vandal runs'), soon).toBe(true);
  // The game has deleted one object and made another.
  await expect.poll(async () => {
    const now = await names(page);
    return [now.includes('Lamp'), now.includes('Bullet')];
  }, soon).toEqual([false, true]);
  await expect.poll(() => page.evaluate(() =>
    (window.__EDITOR_STORE as Store).getState().audioBuses.find(({ name }) => name === 'music')?.volume), soon).toBeCloseTo(0.05, 3);
  await expect.poll(() => logged(page, 'Table moved'), soon).toBe(true);
  expect(await stored(page)).toEqual(before);

  await act(page, 'pause');
  await expect.poll(() => mode(page), soon).toBe('paused');
  expect(await stored(page)).toEqual(before);

  // Stop and the save reach the engine in the same frame.
  await beforeNextSave(page, 'stop');
  expect(await stored(page)).toEqual(before);
  await expect.poll(() => mode(page), soon).toBe('edit');
  await expect.poll(async () => (await names(page)).includes('Bullet'), soon).toBe(false);
  expect(await stored(page)).toEqual(before);
  expect(await buses(page)).toEqual(mixer);

  // Another scene, opened while the game runs, is what is saved and what Stop keeps.
  const opened = structuredClone(before!);
  opened.entities = opened.entities.filter(({ name }) => name !== 'Vandal');
  opened.entities.find(({ name }) => name === 'Table')!.transform.position = [7, 2, 3];
  opened.audioBuses.buses.find(({ name }) => name === 'music')!.volume = 0.2;
  await play(page);
  await expect.poll(async () => (await names(page)).includes('Bullet'), soon).toBe(true);
  expect(await page.evaluate((json) => (window.__EDITOR_STORE as Store).getState().loadScene(json), JSON.stringify(opened))).toBe(true);
  await expect.poll(async () => (await names(page)).some((name) => name === 'Vandal' || name === 'Bullet'), soon).toBe(false);
  expect(await stored(page)).toEqual(opened);
  await act(page, 'stop');
  await expect.poll(() => mode(page), soon).toBe('edit');
  expect(await stored(page)).toEqual(opened);
  expect((await buses(page)).find(({ name }) => name === 'music')?.volume).toBe(0.2);

  // Opened again, both the panel and the next save have the mixer of the author.
  await page.evaluate((json) => (window.__EDITOR_STORE as Store).getState().loadScene(json), JSON.stringify(before));
  await expect.poll(() => buses(page), soon).toEqual(mixer);
  expect(await stored(page)).toEqual(before);
});

// The browser alone used to go to Edit mode. The engine still played, so every later save
// was the scene from before Play and the author's new work was gone.
test('an edit after a script timed out is in the save @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  const [crate, hang] = await page.evaluate(() => {
    const { spawnEntity, setCompletionMode } = (window.__EDITOR_STORE as Store).getState();
    if (!setCompletionMode('sandbox').ok) throw new Error('The scene did not become a sandbox');
    return (['Crate', 'Hang'] as const).map((name, i) => {
      const id = spawnEntity('cube', name, [i + 1, 2, 3]);
      if (!id) throw new Error(`The engine did not spawn ${name}`);
      return id;
    });
  });
  await expect.poll(() => names(page), soon).toEqual(expect.arrayContaining(['Crate', 'Hang']));
  // The loop guard ends a loop. It cannot see into a regular expression.
  await page.evaluate((id) => (window.__EDITOR_STORE as Store).getState()
    .setScript(id, "function onUpdate() { /^(a+)+$/.test('a'.repeat(60) + 'b'); }", true), hang);
  await play(page);
  await expect.poll(() => mode(page), { timeout: E2E_TIMEOUT_NAV_MS }).toBe('edit');

  await page.evaluate((id) => {
    const { renameEntity, spawnEntity } = (window.__EDITOR_STORE as Store).getState();
    renameEntity(id, 'Crate after');
    if (!spawnEntity('cube', 'New', [9, 2, 3])) throw new Error('The engine did not spawn New');
  }, crate);
  await expect.poll(() => names(page), soon).toEqual(expect.arrayContaining(['Crate after', 'New']));
  expect((await stored(page)).entities.map(({ name }) => name)).toEqual(expect.arrayContaining(['Crate after', 'New']));
  // The engine ignores Play while it plays, and only its own answer sets the mode. So
  // this proves that the engine left Play, and not only the browser.
  await play(page);
});
