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
  audioData?: unknown;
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

  // Audio configuration only: no media asset, autoplay or audible playback.
  async function audio(command: string, configured: boolean, payload: Record<string, unknown> = {}) {
    await dispatch(page, command, payload);
    await expect.poll(() => page.evaluate((id) =>
      Object.hasOwn((window.__EDITOR_STORE as Store).getState().entityAudio, id), entityId), soon).toBe(configured);
    const entity = await savedEntity(page, entityId);
    expect(entity.audioData != null).toBe(configured);
    expect(entity.audioEnabled).toBe(configured);
  }
  await audio('set_audio', true, { entityId, volume: 0, autoplay: false });
  await audio('remove_audio', false, { entityId });
  await audio('undo', true);
  await audio('redo', false);
});
