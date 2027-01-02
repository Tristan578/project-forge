import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS } from '../constants';
import { save } from '../lib/saveScene';

type Store = typeof useEditorStore;

test('camera preset preserves the existing target in the real engine export @engine-smoke', async ({ page, editor }) => {
  // Synthetic creator capability response for the tier-gated panel; the scene,
  // editor commands, engine events and serialization below are all real WASM.
  await page.route('**/api/user/profile', (route) => route.fulfill({
    json: { tier: 'creator', displayName: 'Camera fixture', spendableTokens: 0, activeFeatures: null },
  }));
  await editor.load();
  const [camera, player] = await page.evaluate(() => {
    const store = (window.__EDITOR_STORE as Store).getState();
    return [store.spawnEntity('cube', 'Camera fixture'), store.spawnEntity('cube', 'Follow target fixture', [3, 0, 0])] as const;
  });
  if (!camera || !player) throw new Error('Could not spawn camera and target fixtures');
  await expect.poll(() => page.evaluate((ids) => ids.every((id) => id !== null &&
    Object.hasOwn((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes, id)), [camera, player]), {
    timeout: E2E_TIMEOUT_INTERACTION_MS,
  }).toBe(true);
  await page.evaluate(({ cameraId, target }) => (window.__EDITOR_STORE as Store).getState()
    .setGameCamera(cameraId, { mode: 'topDown', targetEntity: target }), { cameraId: camera, target: player });

  const exportedCamera = async () => {
    const scene = JSON.parse(await save(page)) as {
      entities: Array<{ entityId: string; activeGameCamera?: boolean; gameCameraData?: { target_entity?: string; mode?: Record<string, unknown> } }>;
    };
    return scene.entities.find(({ entityId }) => entityId === camera);
  };
  await expect.poll(async () => (await exportedCamera())?.gameCameraData?.target_entity, { timeout: E2E_TIMEOUT_INTERACTION_MS }).toBe(player);

  await page.evaluate((id) => (window.__EDITOR_STORE as Store).getState().selectEntity(id, 'replace'), camera);
  await expect.poll(() => page.evaluate(() => {
    const state = (window.__EDITOR_STORE as Store).getState();
    return state.primaryId === state.describedId && state.primaryTransform !== null ? state.primaryId : null;
  }), { timeout: E2E_TIMEOUT_INTERACTION_MS }).toBe(camera);

  await page.getByRole('button', { name: 'Panels', exact: true }).click();
  await page.getByRole('button', { name: 'Smart Camera', exact: true }).click();
  await page.getByRole('button', { name: 'Select Platformer 3D camera preset' }).click();
  const apply = page.getByRole('button', { name: 'Apply camera preset to selected entity' });
  await expect(apply).toBeEnabled();
  await apply.click();

  await expect.poll(async () => {
    const entity = await exportedCamera();
    return { target: entity?.gameCameraData?.target_entity, mode: Object.keys(entity?.gameCameraData?.mode ?? {})[0], active: entity?.activeGameCamera };
  }, { timeout: E2E_TIMEOUT_INTERACTION_MS }).toEqual({ target: player, mode: 'ThirdPersonFollow', active: true });
});
