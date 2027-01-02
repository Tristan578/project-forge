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

  const originalFile = await save(page);
  const replace = async (json: string) => {
    const before = await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().sceneLoadCount);
    expect(await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().newScene())).toBe(true);
    await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().sceneLoadCount),
      { timeout: E2E_TIMEOUT_INTERACTION_MS }).toBeGreaterThan(before);
    const blank = await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().sceneLoadCount);
    expect(await page.evaluate(file => (window.__EDITOR_STORE as Store).getState().loadScene(file, { projectSet: 'ignore' }), json)).toBe(true);
    await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().sceneLoadCount),
      { timeout: E2E_TIMEOUT_INTERACTION_MS }).toBeGreaterThan(blank);
    await expect.poll(() => page.evaluate(id => Object.hasOwn((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes, id), camera),
      { timeout: E2E_TIMEOUT_INTERACTION_MS }).toBe(true);
  };
  const select = async (target: string | null) => {
    await page.evaluate((id) => (window.__EDITOR_STORE as Store).getState().selectEntity(id, 'replace'), camera);
    await expect.poll(() => page.evaluate(() => {
      const state = (window.__EDITOR_STORE as Store).getState();
      const report = state.cameraSelectionReport;
      return state.primaryId === state.describedId && state.primaryTransform !== null &&
        report?.entityId === state.primaryId && report.descriptionRevision === state.descriptionRevision
        ? { entityId: report.entityId, target: report.targetEntity } : null;
    }), { timeout: E2E_TIMEOUT_INTERACTION_MS }).toEqual({ entityId: camera, target });
  };
  // Reopen the actual saved file; the selected ID is deliberately reused.
  await replace(originalFile);
  await select(player);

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

  // A second scene uses the exact same ID but has no game camera at all.
  // The actual engine must report absence before the preset can be applied.
  const nonCamera = JSON.parse(originalFile) as { entities: Array<{ entityId: string; gameCameraData?: unknown; activeGameCamera?: boolean }> };
  const previous = nonCamera.entities.find(entity => entity.entityId === camera);
  if (!previous) throw new Error('Saved camera fixture missing');
  delete previous.gameCameraData;
  delete previous.activeGameCamera;
  // Issue the engine's supported raw import alias directly while the outgoing
  // camera is selected, rather than clearing selection with another New first.
  const beforeAlias = await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().sceneLoadCount);
  expect(await page.evaluate(file => window.__FORGE_DISPATCH?.('import_scene_json', { json: file }), JSON.stringify(nonCamera))).toBe(true);
  await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().sceneLoadCount),
    { timeout: E2E_TIMEOUT_INTERACTION_MS }).toBeGreaterThan(beforeAlias);
  await expect.poll(() => page.evaluate(id => Object.hasOwn((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes, id), camera),
    { timeout: E2E_TIMEOUT_INTERACTION_MS }).toBe(true);
  await expect(apply).toBeDisabled();
  await select(null);
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect.poll(async () => {
    const entity = await exportedCamera();
    return { target: entity?.gameCameraData?.target_entity ?? null, mode: Object.keys(entity?.gameCameraData?.mode ?? {})[0], active: entity?.activeGameCamera };
  }, { timeout: E2E_TIMEOUT_INTERACTION_MS }).toEqual({ target: null, mode: 'ThirdPersonFollow', active: true });
});
