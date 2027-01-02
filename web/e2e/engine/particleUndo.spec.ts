import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS } from '../constants';
import { save } from '../lib/saveScene';

type Store = typeof useEditorStore;
type ParticleEvent = { entityId: string; configured: boolean; enabled: boolean };
interface SavedEntity {
  entityId: string;
  particleData?: unknown;
  particleEnabled: boolean;
  audioData?: { volume: number };
  audioEnabled: boolean;
}

declare global {
  interface Window {
    __PARTICLE_UNDO_EVENTS_FOR_TEST?: ParticleEvent[];
  }
}

async function dispatch(page: Page, command: string, payload: Record<string, unknown> = {}) {
  expect(await page.evaluate(({ command, payload }) =>
    window.__FORGE_DISPATCH?.(command, payload), { command, payload })).toBe(true);
}

async function savedEntity(page: Page, entityId: string): Promise<SavedEntity> {
  const { entities } = JSON.parse(await save(page)) as { entities: SavedEntity[] };
  const entity = entities.find((entry) => entry.entityId === entityId);
  if (!entity) throw new Error('The effect entity is missing from the actual scene export');
  return entity;
}

// #10841: Rust tests cover the marker transition, but only a real WASM
// journey checks the bridge's reported state AND the scene's saved ECS marker.
// WebGL2 stores particle metadata; this is not a GPU-rendered visual assertion.
test('particle and audio markers survive undo and redo in the live editor @engine-smoke', async ({ page, editor }) => {
  const soon = { timeout: E2E_TIMEOUT_INTERACTION_MS };
  await editor.load();
  const entityId = await page.evaluate(() => {
    const id = (window.__EDITOR_STORE as Store).getState().spawnEntity('cube', 'Undo Effect');
    if (!id) throw new Error('The effect fixture could not be spawned');
    return id;
  });
  await expect.poll(() => page.evaluate((id) =>
    Object.hasOwn((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes, id), entityId), soon).toBe(true);

  // The particle mirror describes only the engine-confirmed primary object.
  // Spawning an object does not select it; establish that real precondition
  // before observing the actual bridge reports through the inspector setter.
  await page.evaluate((id) => (window.__EDITOR_STORE as Store).getState().selectEntity(id, 'replace'), entityId);
  await expect.poll(() => page.evaluate(() => {
    const { primaryId, describedId } = (window.__EDITOR_STORE as Store).getState();
    return { primaryId, describedId };
  }), soon).toEqual({ primaryId: entityId, describedId: entityId });

  await page.evaluate(() => {
    const store = window.__EDITOR_STORE as Store;
    const original = store.getState().setEntityParticle;
    window.__PARTICLE_UNDO_EVENTS_FOR_TEST = [];
    store.setState({ setEntityParticle: (id, data, enabled) => {
      window.__PARTICLE_UNDO_EVENTS_FOR_TEST?.push({ entityId: id, configured: data !== null, enabled });
      original(id, data, enabled);
    } });
  });

  async function particle(command: string, configured: boolean, enabled: boolean, payload: Record<string, unknown> = {}) {
    await page.evaluate(() => { window.__PARTICLE_UNDO_EVENTS_FOR_TEST = []; });
    await dispatch(page, command, payload);
    // An event from the actual bridge, not a mock or optimistic store update.
    await expect.poll(() => page.evaluate((id) =>
      window.__PARTICLE_UNDO_EVENTS_FOR_TEST?.filter((event) => event.entityId === id).at(-1),
    entityId), soon).toEqual({ entityId, configured, enabled });
    const entity = await savedEntity(page, entityId);
    expect(entity.particleData != null).toBe(configured);
    expect(entity.particleEnabled).toBe(enabled);
  }

  await particle('set_particle_preset', true, true, { entityId, preset: 'fire' });
  await particle('undo', false, false);
  await particle('redo', true, true); // adding a playing effect must redo as playing
  await particle('remove_particle', false, false, { entityId });
  await particle('undo', true, true); // removing a playing effect must undo as playing
  await particle('redo', false, false);
  await particle('undo', true, true);
  await particle('stop_particle', true, false, { entityId });
  await particle('remove_particle', false, false, { entityId });
  await particle('undo', true, false); // removal of a stopped effect must not restart it

  // Repeated removals in one deferred frame record an empty second transition,
  // not a second copy of the originally playing effect.
  await particle('play_particle', true, true, { entityId });
  await page.evaluate(() => { window.__PARTICLE_UNDO_EVENTS_FOR_TEST = []; });
  expect(await page.evaluate((id) => [
    window.__FORGE_DISPATCH?.('remove_particle', { entityId: id }),
    window.__FORGE_DISPATCH?.('remove_particle', { entityId: id }),
  ], entityId)).toEqual([true, true]);
  await expect.poll(() => page.evaluate((id) =>
    window.__PARTICLE_UNDO_EVENTS_FOR_TEST?.filter((event) => event.entityId === id).length,
  entityId), soon).toBe(2);
  const removed = await savedEntity(page, entityId);
  expect(removed.particleData == null).toBe(true);
  expect(removed.particleEnabled).toBe(false);
  await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().canRedo), soon).toBe(false);
  await particle('undo', false, false);
  await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().canRedo), soon).toBe(true);
  await particle('undo', true, true);

  // Audio configuration only: no media asset, autoplay or audible playback.
  async function confirmAudio(configured: boolean, enabled: boolean, volume?: number) {
    await expect.poll(() => page.evaluate((id) =>
      Object.hasOwn((window.__EDITOR_STORE as Store).getState().entityAudio, id), entityId), soon).toBe(configured);
    // Presence in the editor mirror can stay unchanged during an update. The
    // engine's actual export is the authoritative marker and value check.
    await expect.poll(async () => {
      const entity = await savedEntity(page, entityId);
      return { configured: entity.audioData != null, enabled: entity.audioEnabled, volume: entity.audioData?.volume };
    }, soon).toEqual({ configured, enabled, volume });
  }
  async function audio(command: string, configured: boolean, enabled: boolean, payload: Record<string, unknown> = {}, volume?: number) {
    await dispatch(page, command, payload);
    await confirmAudio(configured, enabled, volume);
  }
  await audio('set_audio', true, true, { entityId, volume: 0, autoplay: false }, 0);
  await audio('undo', false, false);
  await audio('redo', true, true, {}, 0); // redo of an addition must restore the marker
  await audio('remove_audio', false, false, { entityId });
  await audio('undo', true, true, {}, 0);
  await audio('redo', false, false);
  await audio('undo', true, true, {}, 0);

  // The saved schema supports audio configured independently of its enabled marker.
  const muted = JSON.parse(await save(page)) as { entities: SavedEntity[] };
  const mutedEntity = muted.entities.find((entity) => entity.entityId === entityId);
  if (!mutedEntity) throw new Error('The audio fixture is missing from the saved scene');
  mutedEntity.audioEnabled = false;
  expect(await page.evaluate((json) =>
    (window.__EDITOR_STORE as Store).getState().loadScene(json), JSON.stringify(muted))).toBe(true);
  await confirmAudio(true, false, 0);
  await audio('remove_audio', false, false, { entityId });
  await audio('undo', true, false, {}, 0); // disabled imported audio stays disabled
  await audio('redo', false, false);
  await audio('undo', true, false, {}, 0);
  await audio('set_audio', true, true, { entityId, volume: 0.25 }, 0.25);
  await audio('undo', true, false, {}, 0);
  await audio('redo', true, true, {}, 0.25);
  await audio('undo', true, false, {}, 0);

  // Both writes arrive before the engine applies its deferred commands.
  expect(await page.evaluate((id) => [
    window.__FORGE_DISPATCH?.('set_audio', { entityId: id, volume: 0.25 }),
    window.__FORGE_DISPATCH?.('set_audio', { entityId: id, volume: 0.5 }),
  ], entityId)).toEqual([true, true]);
  await confirmAudio(true, true, 0.5);
  await audio('undo', true, true, {}, 0.25);
  await audio('undo', true, false, {}, 0);

  // A repeated removal shares the same deferred frame. Undoing the second
  // no-op must not bring the first removal's data back prematurely.
  expect(await page.evaluate((id) => [
    window.__FORGE_DISPATCH?.('remove_audio', { entityId: id }),
    window.__FORGE_DISPATCH?.('remove_audio', { entityId: id }),
  ], entityId)).toEqual([true, true]);
  await confirmAudio(false, false);
  await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().canRedo), soon).toBe(false);
  await audio('undo', false, false);
  await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().canRedo), soon).toBe(true);
  await audio('undo', true, false, {}, 0);
});


// #10665: reports for an authored effect on an unselected object must not
// overwrite the selected object's inspector; the engine still saves the edit.
test('a foreign particle update preserves the selected object inspector @engine-smoke', async ({ page, editor }) => {
  const soon = { timeout: E2E_TIMEOUT_INTERACTION_MS };
  await editor.load();
  const [effect, other] = await page.evaluate(() => (['Unselected Effect', 'Selected Cube'] as const).map((name) => {
    const id = (window.__EDITOR_STORE as Store).getState().spawnEntity('cube', name);
    if (!id) throw new Error(`The engine did not spawn ${name}`);
    return id;
  }));
  await expect.poll(() => page.evaluate((ids) => {
    const { nodes } = (window.__EDITOR_STORE as Store).getState().sceneGraph;
    return ids.every(id => Object.hasOwn(nodes, id));
  }, [effect, other]), soon).toBe(true);

  const select = (id: string) => page.evaluate((entityId) =>
    (window.__EDITOR_STORE as Store).getState().selectEntity(entityId, 'replace'), id);
  const inspector = () => page.evaluate(() => {
    const { primaryId, describedId, primaryParticle, particleEnabled } =
      (window.__EDITOR_STORE as Store).getState();
    return { primaryId, describedId, configured: primaryParticle !== null, enabled: particleEnabled };
  });
  await select(other);
  const untouched = { primaryId: other, describedId: other, configured: false, enabled: false };
  await expect.poll(inspector, soon).toEqual(untouched);
  expect((await savedEntity(page, effect)).particleData == null).toBe(true);
  expect((await savedEntity(page, other)).particleData == null).toBe(true);

  await dispatch(page, 'set_particle_preset', { entityId: effect, preset: 'fire' });
  await expect.poll(async () => {
    const entity = await savedEntity(page, effect);
    return { configured: entity.particleData != null, enabled: entity.particleEnabled };
  }, soon).toEqual({ configured: true, enabled: true });
  expect(await inspector()).toEqual(untouched);
  const savedOther = await savedEntity(page, other);
  expect(savedOther.particleData == null).toBe(true);
  expect(savedOther.particleEnabled).toBe(false);
  await select(effect);
  await expect.poll(inspector, soon).toEqual({
    primaryId: effect, describedId: effect, configured: true, enabled: true,
  });
});
