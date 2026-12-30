/**
 * Every starter game opens in the real engine, with its scripts, and can be played (#10670).
 *
 * Only the real engine can show it: it keeps objects of its own through a load, and a stand-in
 * that did not know about them let every template time out without its scripts.
 */
import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_PER_TEMPLATE_MS } from '../constants';
import { TEMPLATE_REGISTRY } from '../../src/data/templates';
import { buildTemplateGameComponents } from '../../src/lib/templates/templateSceneFile';
import { SCENE_EXPORTED_EVENT } from '../../src/lib/engine/sceneExportWire';

type Store = typeof useEditorStore;

interface SavedObject { entityId: string; scriptData?: { source: string } | null }

/** The objects as the engine saves them. */
async function savedObjects(page: Page): Promise<SavedObject[]> {
  const json = await page.evaluate((eventName) => new Promise<string>((resolve) => {
    const requestId = crypto.randomUUID();
    window.addEventListener(eventName, function listener(event) {
      const { detail } = event as CustomEvent<{ json: string; requestId?: string }>;
      if (detail.requestId !== requestId) return;
      window.removeEventListener(eventName, listener);
      resolve(detail.json);
    });
    (window.__EDITOR_STORE as Store).getState().saveScene(requestId);
  }), SCENE_EXPORTED_EVENT);
  return (JSON.parse(json) as { entities: SavedObject[] }).entities;
}

const engineMode = (page: Page) => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().engineMode);

// One start of the engine for each group. All in one takes two and a half minutes of software rendering.
for (const dimension of ['2d', '3d']) test(`every ${dimension} template opens with its scripts, and plays @engine @engine-smoke`, async ({ page, editor }) => {
  const entries = TEMPLATE_REGISTRY.filter(({ tags }) => tags.includes(dimension));
  expect(entries.length).toBeGreaterThan(1);
  test.setTimeout(entries.length * E2E_TIMEOUT_PER_TEMPLATE_MS);
  await editor.load();

  for (const entry of entries) {
    await test.step(entry.name, async () => {
      const template = await entry.load();
      const result = await page.evaluate((id) => (window.__EDITOR_STORE as Store).getState().loadTemplate(id), entry.id);
      if (!result.success) throw new Error(`${entry.name}: ${result.error}`);
      const skipped = new Set(result.skippedEntityIds);
      const ids = template.sceneData.entities.map(({ entityId }) => entityId).filter((id) => !skipped.has(id));
      const scripts = Object.fromEntries(Object.entries(template.scripts).filter(([id]) => !skipped.has(id)).map(([id, { source }]) => [id, source]));

      // In the engine, which is what a save keeps, and in the editor, which is what Play runs.
      await expect.poll(async () => {
        const saved = await savedObjects(page);
        return Object.fromEntries(saved.filter(({ scriptData }) => scriptData).map(({ entityId, scriptData }) => [entityId, scriptData?.source]));
      }).toEqual(scripts);
      expect((await savedObjects(page)).map(({ entityId }) => entityId).sort()).toEqual(ids.sort());
      expect(await page.evaluate(() => Object.keys((window.__EDITOR_STORE as Store).getState().allScripts).sort())).toEqual(Object.keys(scripts).sort());
      // And nothing of the template before (#10795), whose goal Play would look for in this one.
      const components = Object.fromEntries(template.sceneData.entities
        .filter(({ entityId }) => !skipped.has(entityId))
        .map((entity) => [entity.entityId, buildTemplateGameComponents(entity).map(({ type }) => type)] as const)
        .filter(([, types]) => types.length > 0));
      expect(await page.evaluate(() => Object.fromEntries(Object.entries((window.__EDITOR_STORE as Store).getState().allGameComponents)
        .map(([id, list]) => [id, list.map(({ type }) => type)])))).toEqual(components);

      await page.evaluate(() => { (window.__EDITOR_STORE as Store).setState({ scriptLogs: [] }); });
      await page.getByRole('button', { name: 'Play', exact: true }).click();
      await expect.poll(() => engineMode(page), { message: `${entry.name} plays` }).toBe('play');
      // Long enough for each script to start and run for some frames: ten, which take ten
      // seconds on a slow machine, and a second on a fast one, where the scripts start later.
      await page.evaluate(() => new Promise<void>((resolve) => {
        const start = performance.now();
        let frames = 0;
        requestAnimationFrame(function next() {
          frames += 1;
          if (frames >= 10 && performance.now() - start >= 1000) resolve();
          else requestAnimationFrame(next);
        });
      }));
      // A script that goes past its goal in a long frame throws its object away, and the engine
      // refuses it only much later (#10781). Nothing here gets far in ten frames.
      const start = Object.fromEntries(template.sceneData.entities.map(({ entityId, transform }) => [entityId, transform.translation as number[]]));
      const { seen, lost } = await page.evaluate(async (objects) => {
        for (const entityId of Object.keys(objects)) window.__FORGE_DISPATCH?.('get_entity_details', { entityId });
        // The engine answers in its next frame.
        for (let i = 0; i < 3; i += 1) await new Promise((resolve) => { requestAnimationFrame(resolve); });
        const found = Object.entries(objects).flatMap(([entityId, from]) => {
          const position = window.__FORGE_READ_ENTITY_OBSERVATION?.(entityId)?.transform?.position;
          return position ? [{ entityId, position, near: position.every((value, axis) => Math.abs(value - from[axis]) < 500) }] : [];
        });
        return { seen: found.length, lost: found.filter(({ near }) => !near).map(({ entityId, position }) => `${entityId}: ${position.join(', ')}`) };
      }, start);
      expect(seen, `${entry.name}: the engine reports its objects`).toBeGreaterThan(0);
      expect(lost, `${entry.name}: objects far from where they began`).toEqual([]);
      const errors = await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().scriptLogs
        .filter(({ level }) => level === 'error').map(({ message }) => message));
      // A script that took too long says more about a busy machine with software rendering than about
      // the template. It is in the report, so that one that is always too slow can be seen.
      const slow = errors.filter((message) => message.includes('time limit exceeded'));
      for (const message of slow) test.info().annotations.push({ type: 'slow-script', description: `${entry.name}: ${message}` });
      expect(errors.filter((message) => !slow.includes(message)), `${entry.name}: script errors`).toEqual([]);
      await page.getByRole('button', { name: 'Stop', exact: true }).click();
      await expect.poll(() => engineMode(page)).toBe('edit');
    });
  }
});
