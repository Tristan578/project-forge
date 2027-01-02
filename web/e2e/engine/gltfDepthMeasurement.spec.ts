import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS, E2E_TIMEOUT_PIPELINE_LIVE_MS } from '../constants';
import { depthFixtureGlb } from '../lib/deepGltfFixture';
import { save } from '../lib/saveScene';

type Store = typeof useEditorStore;
type Saved = { entities: Array<{ entityId: string; name: string; parentId?: string | null; assetRef?: unknown }> };
const soon = { timeout: E2E_TIMEOUT_INTERACTION_MS };
const idOf = (page: Page, name: string) => page.evaluate(wanted =>
  Object.values((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes).find(node => node.name === wanted)?.entityId, name);
const sceneLoads = (page: Page) => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().sceneLoadCount);
const exportScene = async (page: Page) => JSON.parse(await save(page)) as Saved;

// A positive visual witness, not a claim of pixel-perfect rendering. The
// magenta unlit mesh must appear above the pre-import baseline and disappear
// again when the hierarchy is deleted. Read the actual canvas screenshot.
async function magentaPixels(page: Page) {
  const png = (await page.locator('#game-canvas').screenshot()).toString('base64');
  return page.evaluate(async data => {
    const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    ctx.drawImage(image, 0, 0);
    const { data: rgba } = ctx.getImageData(0, 0, image.width, image.height);
    image.close();
    let count = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i]! > rgba[i + 1]! + 30 && rgba[i + 2]! > rgba[i + 1]! + 30) count++;
    }
    return count;
  }, png);
}

async function attached(page: Page, id: string) {
  // An AnimationPlayer report only comes after the model's hidden parts have
  // spawned; rerun selection if the async loader was not yet done. This is
  // the same real-engine witness used by mergeKeepsChildren.spec.ts.
  let mirrorConfirmed = false;
  try {
    await expect.poll(() => page.evaluate(entityId => {
      const state = (window.__EDITOR_STORE as Store).getState();
      if (state.primaryAnimation?.entityId === entityId) return true;
      state.selectEntity(entityId, 'replace');
      return false;
    }, id), soon).toBe(true);
    mirrorConfirmed = true;
  } finally {
    // Preserve the original selection assertion. Independently query the
    // native registry even when the mirror times out, and attach the actual
    // response; this distinguishes no player/clip from a dropped UI report.
    const observation = await page.evaluate(async entityId => {
      const state = (window.__EDITOR_STORE as Store).getState();
      return {
        primaryId: state.primaryId,
        describedId: state.describedId,
        mirror: state.primaryAnimation,
        object: await window.__FORGE_READ_OBJECT?.(entityId) ?? null,
      };
    }, id);
    await test.info().attach(`animation-${id}`, {
      body: JSON.stringify({ mirrorConfirmed, ...observation }),
      contentType: 'application/json',
    });
    if (mirrorConfirmed) {
      expect(observation.object).toMatchObject({
        found: true, entityId: id,
        animation: { entityId: id, availableClips: expect.arrayContaining([expect.objectContaining({ name: 'Depth probe' })]) },
      });
    }
  }
  await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().clearSelection());
}

// These are candidate measurement points, not chosen production limits.
// Each is an isolated local /dev engine page with no account, model provider,
// downloaded asset, or deliberately over-limit input.
test.describe.configure({ timeout: E2E_TIMEOUT_PIPELINE_LIVE_MS });
for (const [ownerLevels, nodeLevels, skin] of [[1, 1, false], [16, 16, true], [16, 32, true], [16, 64, true]] as const) {
  test(`measure glTF owner=${ownerLevels} nodes=${nodeLevels} skin=${skin} @engine-smoke`, async ({ page, editor }) => {
    await editor.load();
    const beforeReset = await sceneLoads(page);
    expect(await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().newScene())).toBe(true);
    await expect.poll(() => sceneLoads(page), soon).toBeGreaterThan(beforeReset);
    const baseline = await magentaPixels(page);

    const parents = await page.evaluate(count => {
      const { spawnEntity } = (window.__EDITOR_STORE as Store).getState();
      return Array.from({ length: count }, (_, i) => {
        // Empty is not a spawnable engine type. Real point lights provide
        // identity-transform ECS owners without visible meshes occluding the
        // unlit glTF witness. Keep the full requested depth.
        const id = spawnEntity('point_light', `Depth owner ${i}`, [0, 0, 0]);
        if (!id) throw new Error('Owner spawn refused');
        return id;
      });
    }, ownerLevels);
    await expect.poll(() => page.evaluate(ids => ids.every(id => Object.hasOwn(
      (window.__EDITOR_STORE as Store).getState().sceneGraph.nodes, id)), parents), soon).toBe(true);
    await page.evaluate(ids => {
      const { reparentEntity } = (window.__EDITOR_STORE as Store).getState();
      for (let i = 1; i < ids.length; i++) reparentEntity(ids[i]!, ids[i - 1]!);
    }, parents);

    const fixture = depthFixtureGlb(nodeLevels, skin).toString('base64');
    const imported = await page.evaluate(glb => (window.__EDITOR_STORE as Store).getState().importGltf(glb, 'Depth model.glb'), fixture);
    expect(imported.success).toBe(true);
    await expect.poll(() => idOf(page, 'Depth model.glb'), soon).toBeDefined();
    const model = (await idOf(page, 'Depth model.glb'))!;
    await attached(page, model);
    await page.evaluate(({ id, parent }) => (window.__EDITOR_STORE as Store).getState().reparentEntity(id, parent),
      { id: model, parent: parents.at(-1)! });
    await expect.poll(async () => (await exportScene(page)).entities.find(e => e.entityId === model)?.parentId, soon).toBe(parents.at(-1));
    await expect.poll(() => magentaPixels(page), soon).toBeGreaterThan(baseline + 20);

    const beforeReplacement = await sceneLoads(page);
    const saved = await exportScene(page);
    expect(saved.entities.find(e => e.entityId === model)?.assetRef).toBeDefined();
    for (let i = 1; i < parents.length; i++) {
      expect(saved.entities.find(e => e.entityId === parents[i])?.parentId).toBe(parents[i - 1]);
    }
    const newModel = 'deep-model-reopened';
    const next = { ...saved, entities: saved.entities.map(e => e.entityId === model ?
      { ...e, entityId: newModel, name: 'Reopened model' } : e) };
    expect(await page.evaluate(json => (window.__EDITOR_STORE as Store).getState().loadScene(json,
      { rejectionStrandsEditor: false, projectSet: 'ignore' }), JSON.stringify(next))).toBe(true);
    await expect.poll(() => sceneLoads(page), soon).toBeGreaterThan(beforeReplacement);
    await expect.poll(() => idOf(page, 'Depth model.glb'), soon).toBeUndefined();
    await expect.poll(() => idOf(page, 'Reopened model'), soon).toBe(newModel);
    await attached(page, newModel);
    await expect.poll(() => magentaPixels(page), soon).toBeGreaterThan(baseline + 20);
    expect((await exportScene(page)).entities.find(e => e.entityId === newModel)?.parentId).toBe(parents.at(-1));

    await page.evaluate(id => {
      const state = (window.__EDITOR_STORE as Store).getState();
      state.setSelection([id], id, 'Depth owner 0');
      state.deleteSelectedEntities();
    }, parents[0]!);
    await expect.poll(() => idOf(page, 'Reopened model'), soon).toBeUndefined();
    await expect.poll(() => magentaPixels(page), soon).toBeLessThanOrEqual(baseline + 5);
    expect((await exportScene(page)).entities.some(e => e.entityId === newModel || parents.includes(e.entityId))).toBe(false);
    const fresh = await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().spawnEntity('cube', 'Depth continued'));
    expect(fresh).toBeTruthy();
    await expect.poll(async () => (await exportScene(page)).entities.some(e => e.entityId === fresh), soon).toBe(true);
  });
}
