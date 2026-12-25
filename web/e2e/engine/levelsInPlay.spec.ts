import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS, E2E_TIMEOUT_NAV_MS } from '../constants';
import { save } from '../lib/saveScene';

type Store = typeof useEditorStore;
const soon = { timeout: E2E_TIMEOUT_INTERACTION_MS };

/** The whole scene file. The engine does not promise an order of the objects. */
async function stored(page: Page) {
  const scene = JSON.parse(await save(page)) as { entities: { entityId: string }[] };
  scene.entities.sort((a, b) => a.entityId.localeCompare(b.entityId));
  return scene;
}
const names = (page: Page) => page.evaluate(() =>
  Object.values((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes).map(({ name }) => name).sort());
const logs = (page: Page) => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().scriptLogs.map(({ message }) => message));
const mode = (page: Page) => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().engineMode);
const music = (page: Page) => page.evaluate(() =>
  (window.__EDITOR_STORE as Store).getState().audioBuses.find(({ name }) => name === 'music')?.volume);
async function spawn(page: Page, name: string, script?: string) {
  const id = await page.evaluate((label) => (window.__EDITOR_STORE as Store).getState().spawnEntity('cube', label, [1, 2, 3]), name);
  if (!id) throw new Error(`The engine did not spawn ${name}`);
  await expect.poll(() => names(page), soon).toContain(name);
  if (!script) return;
  await page.evaluate(([entityId, source]) => (window.__EDITOR_STORE as Store).getState().setScript(entityId, source, true), [id, script]);
  await expect.poll(() => page.evaluate((entityId) => Object.hasOwn((window.__EDITOR_STORE as Store).getState().allScripts, entityId), id), soon).toBe(true);
}

// #10786. Only the engine can tell whether the scene of the author comes through a game of
// several scenes unchanged, because the level takes its place there.
for (const type of ['3d', '2d'] as const) test(`a ${type} game goes to another scene and back, and the open scene stays as it was @engine-smoke`, async ({ page, editor }) => {
  await editor.load();
  if (type === '2d') {
    await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().setProjectType('2d'));
    await expect.poll(async () => (JSON.parse(await save(page)) as { metadata: { projectType: string } }).metadata.projectType, soon).toBe('2d');
  }
  const main = await page.evaluate(() => {
    const store = (window.__EDITOR_STORE as Store).getState();
    if (!store.setCompletionMode('sandbox').ok) throw new Error('The scene did not become a sandbox');
    store.createNewScene('Cave');
    return (window.__EDITOR_STORE as Store).getState().activeSceneId!;
  });
  await spawn(page, 'Crate', `let asked = false, left = false;
    function onStart() { forge.log('Start in ' + forge.scene.getCurrent() + ' with ' + forge.state.get('lives')); }
    function onUpdate() {
      if (left || forge.state.get('lives') !== undefined) return;
      if (!asked) { asked = true; forge.scene.load('Nowhere'); return; }
      left = true;
      forge.setPosition(entityId, 50, 0, 0);
      forge.state.set('lives', 2);
      forge.scene.load('Cave', { duration: 200 });
    }`);
  const switchTo = (id: string) => page.evaluate((scene) => (window.__EDITOR_STORE as Store).getState().switchScene(scene), id);
  const cave = await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().scenes.find(({ name }) => name === 'Cave')!.id);
  await switchTo(cave);
  await expect.poll(() => names(page), soon).not.toContain('Crate');
  await page.evaluate(() => {
    const store = (window.__EDITOR_STORE as Store).getState();
    store.updateAudioBus('music', { volume: 0.2 });
    store.updateEnvironment({ clearColor: [0.8, 0.1, 0.1] });
  });
  await spawn(page, 'Pearl', `let left = false;
    function onStart() { forge.log('Start in ' + forge.scene.getCurrent() + ' with ' + forge.state.get('lives')); }
    function onUpdate() {
      if (left || forge.scene.findByName('Go').length === 0) return;
      left = true;
      forge.state.set('lives', 1);
      forge.scene.load('Main', { type: 'instant' });
    }`);
  await switchTo(main);
  await expect.poll(() => names(page), soon).toContain('Crate');
  const before = await stored(page);

  const play = () => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().play());
  expect(await play(), 'Play was refused').toBe(true);
  // The first Play loads the script worker.
  await expect.poll(() => logs(page), { timeout: E2E_TIMEOUT_NAV_MS }).toContain('Start in Cave with 2');
  expect((await logs(page)).filter((message) => message.includes('"Nowhere"'))).toHaveLength(1);
  await expect.poll(async () => (await names(page)).filter((name) => name === 'Crate' || name === 'Pearl'), soon).toEqual(['Pearl']);
  expect(await mode(page)).toBe('play');
  await expect(page.getByRole('status').filter({ hasText: 'Playing' })).toContainText('Cave');
  // What the browser plays the sound with.
  await expect.poll(() => music(page), soon).toBeCloseTo(0.2, 3);
  expect(await stored(page), 'a save in the other scene').toEqual(before);

  // The scene with this object is left as soon as the script sees it, so nothing here can wait for it.
  await page.evaluate(() => { (window.__EDITOR_STORE as Store).getState().spawnEntity('cube', 'Go', [1, 2, 3]); });
  await expect.poll(() => logs(page), soon).toContain('Start in Main with 1');
  await expect.poll(async () => (await names(page)).filter((name) => ['Crate', 'Pearl', 'Go'].includes(name)), soon).toEqual(['Crate']);
  expect(await stored(page), 'a save back in the first scene').toEqual(before);

  // Stop in the middle of the other scene, which is where most is to be put back.
  const stop = () => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().stop());
  await stop();
  await expect.poll(() => mode(page), soon).toBe('edit');
  await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().clearScriptLogs());
  expect(await play()).toBe(true);
  await expect.poll(() => logs(page), soon).toContain('Start in Cave with 2');
  await stop();
  await expect.poll(() => mode(page), soon).toBe('edit');
  await expect.poll(async () => (await names(page)).filter((name) => name === 'Crate' || name === 'Pearl'), soon).toEqual(['Crate']);
  expect(await stored(page), 'a save after Stop').toEqual(before);
  expect(await music(page)).not.toBeCloseTo(0.2, 3);
});
