import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { save } from '../lib/saveScene';
import { E2E_TIMEOUT_INTERACTION_MS, E2E_TIMEOUT_PIPELINE_LIVE_MS } from '../constants';

type Store = typeof useEditorStore;

const soon = { timeout: E2E_TIMEOUT_INTERACTION_MS };

/** `PLAY_PRESSES=50` for the full proof of #10666; CI presses often enough for one of each start. */
const PRESSES = Number(process.env.PLAY_PRESSES ?? 6);
if (PRESSES > 6) test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS * Math.ceil(PRESSES / 10));

/** Above the ground, exactly on it, and half inside it, where the Add menu puts a new object. */
const STARTS = [1, 0.5, 0];

// The first game of a beginner: a Plane, a Cube as the player, Physics ticked on both. The
// fault came and went with the length of the first frame, so one press proves nothing.
test('the player stands on the visible ground every time Play is pressed @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  // The engine answers commands from its first frame on, a little after it is loaded.
  await expect.poll(() => page.evaluate(() =>
    Object.keys((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes).length), soon).toBeGreaterThan(0);
  const { ground, player } = await page.evaluate(() => {
    const state = (window.__EDITOR_STORE as Store).getState();
    if (!state.setCompletionMode('sandbox').ok) throw new Error('The scene did not become a sandbox');
    const spawn = (type: 'plane' | 'cube', name: string, at: [number, number, number]) => {
      const id = state.spawnEntity(type, name, at);
      if (!id) throw new Error(`The engine did not spawn ${name}`);
      return id;
    };
    // At the origin, as a beginner does. The old fault also depended on the place.
    for (const { entityId, components } of Object.values(state.sceneGraph.nodes)) {
      if (components.includes('Mesh3d')) {
        state.selectEntity(entityId, 'replace');
        state.deleteSelectedEntities();
      }
    }
    return { ground: spawn('plane', 'Ground', [0, 0, 0]), player: spawn('cube', 'Player', [0, 1, 0]) };
  });
  await expect.poll(() => page.evaluate((ids) => {
    const { nodes } = (window.__EDITOR_STORE as Store).getState().sceneGraph;
    return ids.every((id) => Object.hasOwn(nodes, id));
  }, [ground, player]), soon).toBe(true);

  await page.evaluate(([groundId, playerId]) => {
    const state = (window.__EDITOR_STORE as Store).getState();
    state.updateTransform(groundId, 'scale', [10, 1, 10]);
    // Only the box, as in the Inspector: the ground must not fall by itself.
    state.togglePhysics(groundId, true);
    state.togglePhysics(playerId, true);
    state.addGameComponent(playerId, {
      type: 'characterController',
      characterController: { speed: 5, jumpHeight: 2, gravityScale: 1, canDoubleJump: false },
    });
    // At rest: the same height for ten updates, a second and a half after the start or later. A
    // fixed number of updates took longer than the test waits on a machine with one frame a
    // second. A player that falls is never at rest and is reported at the 90th update.
    state.setScript(playerId, `let n = 0, still = 0, last = null, done = false;
      function onUpdate() {
        const height = forge.getTransform('${playerId}').position[1];
        still = last !== null && Math.abs(height - last) < 0.0001 ? still + 1 : 0;
        last = height;
        n += 1;
        if (done || !((still >= 10 && forge.time.elapsed >= 1.5) || n >= 90)) return;
        done = true;
        forge.log('height ' + height);
      }`, true);
  }, [ground, player] as const);

  // Not only sent: Stop goes back to what the engine held when Play started.
  await expect.poll(async () => {
    const { entities } = JSON.parse(await save(page)) as { entities: { entityId: string; physicsEnabled?: boolean; gameComponents?: unknown }[] };
    const [floor, hero] = [ground, player].map((id) => entities.find(({ entityId }) => entityId === id));
    return Boolean(floor?.physicsEnabled && hero?.physicsEnabled && hero.gameComponents);
  }, { timeout: E2E_TIMEOUT_INTERACTION_MS * 3 }).toBe(true);

  const mode = () => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().engineMode);
  const heights = () => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().scriptLogs
    .filter(({ message }) => message.startsWith('height ')).map(({ message }) => Number(message.slice(7))));

  const wrong: string[] = [];
  for (let press = 0; press < PRESSES; press += 1) {
    const start = STARTS[press % STARTS.length];
    await page.evaluate(([id, y]) => (window.__EDITOR_STORE as Store).getState()
      .updateTransform(id, 'position', [0, y, 0]), [player, start] as const);
    await page.evaluate(() => { (window.__EDITOR_STORE as Store).getState().clearScriptLogs(); });
    expect(await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().play()), 'Play was refused').toBe(true);
    await expect.poll(async () => (await heights()).length, { timeout: E2E_TIMEOUT_INTERACTION_MS * 3 }).toBe(1);
    const [height] = await heights();
    if (Math.abs(height - 0.52) > 0.02) wrong.push(`press ${press + 1}, start ${start}: ${height}`);
    await page.evaluate(() => { (window.__EDITOR_STORE as Store).getState().stop(); });
    await expect.poll(mode, soon).toBe('edit');
  }
  expect(wrong, `${wrong.length} of ${PRESSES} presses`).toEqual([]);
});

// #10666. The script's call goes through the bridge, which no native test compiles. In the air
// and without gravity, nothing but the rule can stop the crate.
test('a crate that a script puts back stays there @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  const id = await page.evaluate(() => {
    const { spawnEntity, setCompletionMode } = (window.__EDITOR_STORE as Store).getState();
    if (!setCompletionMode('sandbox').ok) throw new Error('The scene did not become a sandbox');
    return spawnEntity('cube', 'Crate', [0, 5, 0]);
  });
  if (!id) throw new Error('The engine did not spawn the crate');
  await expect.poll(() => page.evaluate((crate) =>
    Object.hasOwn((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes, crate), id), soon).toBe(true);
  await page.evaluate((crate) => {
    const state = (window.__EDITOR_STORE as Store).getState();
    state.togglePhysics(crate, true);
    // By place and time, not by a number of updates: some machines draw one frame a second.
    state.setScript(crate, `let pushed = false, back = 0, done = false;
      function onUpdate() {
        const x = forge.getTransform('${crate}').position[0];
        if (!pushed) {
          pushed = true;
          forge.physics.applyImpulse('${crate}', 3, 0, 0);
        } else if (!back) {
          if (x < 0.5) return;
          back = forge.time.elapsed;
          forge.setPosition('${crate}', -8, 5, 0);
        } else if (!done && forge.time.elapsed - back >= 0.5) {
          done = true;
          forge.log('put back at ' + x.toFixed(2));
        }
      }`, true);
  }, id);
  // The first change makes the physics, and only the next frame can change it.
  await expect.poll(async () => {
    const { entities } = JSON.parse(await save(page)) as { entities: { entityId: string; physicsEnabled?: boolean }[] };
    return entities.find(({ entityId }) => entityId === id)?.physicsEnabled;
  }, soon).toBe(true);
  await page.evaluate((crate) => { window.__FORGE_DISPATCH?.('update_physics', { entityId: crate, gravityScale: 0 }); }, id);
  await expect.poll(async () => (await save(page)).replace(/\s/g, ''), soon).toMatch(/"gravity_?[sS]cale":0(\.0)?[,}]/);

  expect(await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().play()), 'Play was refused').toBe(true);
  const place = () => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().scriptLogs
    .filter(({ message }) => message.startsWith('put back at ')).map(({ message }) => Number(message.slice(12))));
  await expect.poll(async () => (await place()).length, { timeout: E2E_TIMEOUT_INTERACTION_MS * 6 }).toBe(1);
  expect((await place())[0]).toBeCloseTo(-8, 1);
});
