import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_SHORT_MS } from '../constants';
import { SCENE_EXPORTED_EVENT } from '../../src/lib/engine/sceneExportWire';

type Store = typeof useEditorStore;

/** Save the way the toolbar does, and return the JSON it would store. */
async function save(page: Page): Promise<string> {
  return page.evaluate(({ eventName, timeout }) => new Promise<string>((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{ json: string; requestId?: string }>).detail;
      if (detail.requestId !== requestId) return;
      clearTimeout(timer);
      window.removeEventListener(eventName, listener);
      resolve(detail.json);
    };
    const timer = window.setTimeout(() => reject(new Error('The scene export timed out')), timeout);
    window.addEventListener(eventName, listener);
    (window.__EDITOR_STORE as Store).getState().saveScene(requestId);
  }), { eventName: SCENE_EXPORTED_EVENT, timeout: E2E_TIMEOUT_SHORT_MS });
}

async function load(page: Page, json: string) {
  expect(await page.evaluate((scene) =>
    (window.__EDITOR_STORE as Store).getState().loadScene(scene), json)).toBe(true);
}

async function openUiBuilder(page: Page) {
  await page.locator('.dv-tab', { hasText: 'UI Builder' }).click();
  await expect(page.getByTitle('Create new screen')).toBeVisible();
}

async function openDialogueEditor(page: Page) {
  const menu = page.getByTitle('Show/hide panels');
  await menu.click();
  await page.getByRole('button', { name: 'Dialogue Editor' }).click();
  await menu.click();
  await expect(page.getByTitle('New Tree')).toBeVisible();
}

// #10557. The engine has its own `gameUi` field, so only the real one can show that
// it accepts what the editor writes there and that the scene still loads.
test('a HUD made in the UI builder is still there after save, reload and open @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  await openUiBuilder(page);
  page.once('dialog', (dialog) => dialog.accept('My HUD'));
  await page.getByTitle('Create new screen').click();
  await page.getByRole('button', { name: 'HUD', exact: true }).click();
  await expect(page.getByRole('button', { name: 'My HUD', exact: true })).toBeVisible();
  const saved = await save(page);
  const savedUi = JSON.parse(JSON.parse(saved).gameUi);
  expect(savedUi.screens).toMatchObject([{ name: 'My HUD', widgets: [{ name: 'score_text' }, { name: 'health_bar' }, { name: 'ammo_text' }] }]);

  // A reload drops everything the page holds in memory.
  await editor.load();
  await openUiBuilder(page);
  await page.getByRole('button', { name: 'No screen selected' }).click();
  await expect(page.getByText('No screens', { exact: true })).toBeVisible();
  await load(page, saved);
  await expect(page.getByRole('button', { name: 'My HUD 3 widgets' })).toBeVisible();
  // Exported again by the engine after the load, not echoed from the first save.
  expect(JSON.parse(JSON.parse(await save(page)).gameUi)).toEqual(savedUi);
});

// #10562. The engine does not know the `dialogue` key, so only the real one can show that
// it accepts a scene that has it.
test('a dialogue tree is still there after save, reload and open @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  await openDialogueEditor(page);
  await page.getByTitle('New Tree').click();
  await page.getByLabel('Tree Name').fill('Gate guard');
  const saved = await save(page);
  const savedDialogue = JSON.parse(JSON.parse(saved).dialogue);
  expect(Object.values(savedDialogue.trees)).toMatchObject([{ name: 'Gate guard', nodes: [{ type: 'text' }] }]);

  // A reload drops everything the page holds in memory.
  await editor.load();
  await openDialogueEditor(page);
  await expect(page.getByRole('option', { name: 'Gate guard' })).toHaveCount(0);
  await load(page, saved);
  await expect(page.getByRole('option', { name: 'Gate guard' })).toHaveCount(1);
  // Exported again by the engine after the load, not echoed from the first save.
  expect(JSON.parse(JSON.parse(await save(page)).dialogue)).toEqual(savedDialogue);
});
