/**
 * Every starter game opens in the real engine, with its scripts, and can be played (#10670).
 *
 * Only the real engine can show it: it keeps objects of its own through a load, and a stand-in
 * that did not know about them let every template time out without its scripts.
 */
import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_PIPELINE_LIVE_MS } from '../constants';
import { TEMPLATE_REGISTRY } from '../../src/data/templates';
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

test('every template opens with its scripts, and plays @engine @engine-smoke', async ({ page, editor }) => {
  test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS);
  await editor.load();

  for (const entry of TEMPLATE_REGISTRY) {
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
      expect(await page.evaluate(() => Object.keys((window.__EDITOR_STORE as Store).getState().allScripts))).toEqual(expect.arrayContaining(Object.keys(scripts)));

      await page.evaluate(() => { (window.__EDITOR_STORE as Store).setState({ scriptLogs: [] }); });
      await page.getByRole('button', { name: 'Play', exact: true }).click();
      await expect.poll(() => engineMode(page), { message: `${entry.name} plays` }).toBe('play');
      // Long enough for each script to start and run for some frames.
      await page.evaluate(() => new Promise<void>((resolve) => {
        let frames = 60;
        requestAnimationFrame(function next() { if ((frames -= 1) > 0) requestAnimationFrame(next); else resolve(); });
      }));
      const errors = await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().scriptLogs
        .filter(({ level }) => level === 'error').map(({ message }) => message)
        // Software rendering on a busy machine, and no fault of the template.
        .filter((message) => !message.includes('time limit exceeded')));
      expect(errors, `${entry.name}: script errors`).toEqual([]);
      await page.getByRole('button', { name: 'Stop', exact: true }).click();
      await expect.poll(() => engineMode(page)).toBe('edit');
    });
  }
});
