import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import type { useChatStore } from '@/stores/chatStore';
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

async function play(page: Page) {
  expect(await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().play()), 'Play was refused').toBe(true);
  await expect.poll(() => mode(page), soon).toBe('play');
}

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
        forge.destroy('${lamp}');
        forge.setPosition('${table}', 50, 0, 0);
        // On top of the move before it. It used to go back to the old place (#10780).
        forge.translate('${table}', 0, 1, 0);
        // Queries are snapshots: changing their returned arrays must not
        // rewrite the queued move or the next authoritative engine report.
        const read = forge.getTransform('${table}');
        const listed = forge.scene.getEntities().find(entity => entity.id === '${table}');
        if (!read || !listed) throw new Error('Table transform query missing');
        read.position[0] = 99;
        listed.position[1] = 99;
        forge.log('Table snapshot mutations exercised');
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

  await play(page);
  // The game has deleted one object and made another.
  await expect.poll(async () => {
    const now = await names(page);
    return [now.includes('Lamp'), now.includes('Bullet')];
  }, soon).toEqual([false, true]);
  await expect.poll(() => page.evaluate(() =>
    (window.__EDITOR_STORE as Store).getState().audioBuses.find(({ name }) => name === 'music')?.volume), soon).toBeCloseTo(0.05, 3);
  await expect.poll(() => page.evaluate(() =>
    (window.__EDITOR_STORE as Store).getState().scriptLogs.some(({ message }) => message === 'Table moved')), soon).toBe(true);
  await expect.poll(() => page.evaluate(() =>
    (window.__EDITOR_STORE as Store).getState().scriptLogs.some(({ message }) => message === 'Table snapshot mutations exercised')), soon).toBe(true);
  // Query the real engine, not the worker's optimistic same-frame mirror.
  // A lost relative move would leave Y=0 even if the log still reports X>40.
  await expect.poll(() => page.evaluate(async id => {
    if (!window.__FORGE_DISPATCH?.('get_entity_details', { entityId: id })) throw new Error('Native transform query refused');
    for (let i = 0; i < 3; ++i) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    return window.__FORGE_READ_ENTITY_OBSERVATION?.(id)?.transform?.position ?? null;
  }, ids[0]), soon).toEqual([50, 1, 0]);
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
  expect(await buses(page)).toEqual(mixer);

  // Another scene, opened while the game runs, ends the game (#10642). It is what is left and saved.
  const opened = structuredClone(before!);
  opened.entities = opened.entities.filter(({ name }) => name !== 'Vandal');
  opened.entities.find(({ name }) => name === 'Table')!.transform.position = [7, 2, 3];
  opened.audioBuses.buses.find(({ name }) => name === 'music')!.volume = 0.2;
  await play(page);
  await expect.poll(async () => (await names(page)).includes('Bullet'), soon).toBe(true);
  expect(await page.evaluate((json) => (window.__EDITOR_STORE as Store).getState().loadScene(json), JSON.stringify(opened))).toBe(true);
  await expect.poll(async () => (await names(page)).some((name) => name === 'Vandal' || name === 'Bullet'), soon).toBe(false);
  expect(await stored(page)).toEqual(opened);
  await expect.poll(() => mode(page), soon).toBe('edit');
  expect(await stored(page)).toEqual(opened);
  expect((await buses(page)).find(({ name }) => name === 'music')?.volume).toBe(0.2);

  // Opened again, both the panel and the next save have the mixer of the author.
  await page.evaluate((json) => (window.__EDITOR_STORE as Store).getState().loadScene(json), JSON.stringify(before));
  await expect.poll(() => buses(page), soon).toEqual(mixer);
  expect(await stored(page)).toEqual(before);
});

// The replacement tool formerly queued objects in the same frame as clear
// and automatic Stop, which then restored the empty snapshot. Substitute
// only the model's proposed tool call, not the executor, store or engine.
test('assistant replacement survives automatic Stop and save [substituted: AI generation] @engine-smoke', {
  annotation: { type: 'substitution', description: 'AI generation' },
}, async ({ page, editor }) => {
  await editor.load();
  await page.evaluate(() => {
    const store = (window.__EDITOR_STORE as Store).getState();
    if (!store.setCompletionMode('sandbox').ok) throw new Error('The scene did not become a sandbox');
    if (!store.spawnEntity('cube', 'Outgoing')) throw new Error('The engine did not spawn Outgoing');
  });
  await expect.poll(() => names(page), soon).toContain('Outgoing');
  await play(page);
  await act(page, 'pause');
  await expect.poll(() => mode(page), soon).toBe('paused');

  const result = await page.evaluate(async () => {
    const chat = window.__CHAT_STORE as typeof useChatStore;
    const messageId = 'replacement-fixture';
    chat.setState((state) => ({
      messages: [...state.messages, {
        id: messageId,
        role: 'assistant',
        content: 'Replace the scene with a table.',
        timestamp: Date.now(),
        toolCalls: [{
          id: 'replacement-tool',
          name: 'create_scene_from_description',
          status: 'preview',
          undoable: true,
          input: { clearExisting: true, entities: [{ type: 'cube', name: 'Replacement Table', position: [2, 3, 4] }] },
        }],
      }],
    }));
    // The actual client approval action invokes the actual tool executor.
    await chat.getState().approveToolCalls(messageId);
    return chat.getState().messages.find((message) => message.id === messageId)?.toolCalls?.[0];
  });
  expect(result?.status, result?.error).toBe('success');
  await expect.poll(() => mode(page), soon).toBe('edit');
  await expect.poll(() => names(page), soon).toContain('Replacement Table');
  expect(await names(page)).not.toContain('Outgoing');
  await expect.poll(async () => (await stored(page)).entities.find(({ name }) => name === 'Replacement Table')?.transform.position, soon).toEqual([2, 3, 4]);
  expect((await stored(page)).entities.some(({ name }) => name === 'Outgoing')).toBe(false);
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
