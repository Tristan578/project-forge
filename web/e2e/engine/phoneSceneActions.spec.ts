import type { useEditorStore } from '@/stores/editorStore';
import { emptySceneFile } from '@/lib/scenes/sceneValidation';
import { E2E_HYDRATION_TIMEOUT_MS } from '../../src/lib/config/timeouts';
import { E2E_TIMEOUT_ENGINE_FULL_MS } from '../constants';
import { test, expect } from '../fixtures/editor.fixture';

type Store = typeof useEditorStore;

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

// #10675: geometry and actual native scene actions, independently of the
// first-run message fixture. editor.load suppresses overlays for this test;
// priority/preemption has separate mounted coverage, not a claim here.
test('phone Add and native scene actions remain reachable at 320 and 390 CSS px @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  const toolbar = page.getByRole('toolbar', { name: 'Scene actions' });
  const names = ['Undo', 'Redo', 'New Scene'];
  const consent = page.getByRole('region', { name: 'Cookie consent' });
  const nodes = () => page.evaluate(() => Object.keys((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes));
  for (const [width, height] of [[320, 568], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await expect(toolbar).toBeVisible();
    const camera = page.getByRole('toolbar', { name: 'Camera view presets' });
    await expect(camera).toBeVisible();
    for (const name of names) {
      const button = toolbar.getByRole('button', { name, exact: true });
      const bounds = await button.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.width).toBeGreaterThanOrEqual(44);
      expect(bounds!.height).toBeGreaterThanOrEqual(44);
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.y).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(height);
      await expect.poll(() => button.evaluate(element => {
        const b = element.getBoundingClientRect();
        return document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest('button') === element;
      })).toBe(true);
    }
    const actions = await toolbar.boundingBox();
    const presets = await camera.boundingBox();
    expect(actions!.x + actions!.width).toBeLessThanOrEqual(presets!.x);
    await expect(consent).toBeVisible();
    await page.getByRole('button', { name: 'Add Entity', exact: true }).tap();
    await expect(consent).toHaveCount(0);
    const menu = page.getByRole('menu', { name: 'Add entity' });
    const box = await menu.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(height);
    await page.keyboard.press('End');
    const last = menu.getByRole('menuitem').last();
    await expect(last).toBeInViewport({ ratio: 1 });
    await last.click({ trial: true });
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(consent).toBeVisible();
  }
  // Exercise the explicit real consent choice once the menu reachability check
  // has proven consent was not silently recorded or hidden permanently.
  await consent.getByRole('button', { name: 'Decline', exact: true }).tap();
  await expect(consent).toHaveCount(0);
  const before = await nodes();
  await page.getByRole('button', { name: 'Add Entity', exact: true }).tap();
  await page.getByRole('menu', { name: 'Add entity' }).getByRole('menuitem', { name: 'Cube', exact: true }).tap();
  await expect.poll(async () => (await nodes()).length).toBeGreaterThan(before.length);
  const added = (await nodes()).find(id => !before.includes(id));
  expect(added).toBeTruthy();
  const undo = toolbar.getByRole('button', { name: 'Undo', exact: true });
  const redo = toolbar.getByRole('button', { name: 'Redo', exact: true });
  await expect(undo).toBeEnabled();
  await undo.tap();
  await expect.poll(nodes).not.toContain(added);
  await expect(redo).toBeEnabled();
  await redo.tap();
  await expect.poll(nodes).toContain(added);
  await toolbar.getByRole('button', { name: 'New Scene', exact: true }).tap();
  const question = page.getByRole('alertdialog');
  await expect(question).toBeVisible();
  await question.getByRole('button', { name: 'Cancel', exact: true }).tap();
  await expect(question).toHaveCount(0);
  expect(await nodes()).toContain(added);
  await toolbar.getByRole('button', { name: 'New Scene', exact: true }).tap();
  await question.getByRole('button', { name: 'Confirm', exact: true }).tap();
  await expect.poll(nodes).not.toContain(added);

  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(toolbar).toHaveCount(0);
  await expect(page.getByRole('toolbar', { name: 'Camera view presets' })).toBeVisible();
});

// #11124: this is deliberately a real first-run, not editor.load() (which
// suppresses the very messages under test). Only the WebGL2 engine choice and
// a synthetic browser-local recovery entry are fixture state.
test('phone first-run automatic messages preempt tutorial focus and actions @engine-smoke', async ({ page }) => {
  const fixtureProject = 'phone-message-order-fixture';
  await page.route('**/api/projects/**', route => route.fulfill({ status: 404, json: { error: 'Synthetic local fixture only' } }));
  await page.addInitScript(() => {
    localStorage.setItem('forge:preferred-backend', 'webgl2');
    (window as Window & { __SKIP_ENGINE?: boolean }).__SKIP_ENGINE = false;
  });
  await page.goto('/dev');
  await page.waitForFunction(() => (window as Window & { __FORGE_ENGINE_READY?: boolean }).__FORGE_ENGINE_READY === true,
    undefined, { timeout: E2E_HYDRATION_TIMEOUT_MS });
  await expect(page.locator('canvas[data-editor-region="canvas"]').first()).toBeVisible({ timeout: E2E_TIMEOUT_ENGINE_FULL_MS });

  const wizard = page.locator('[role="dialog"][aria-labelledby="onboarding-wizard-title"]');
  const tutorial = page.getByTestId('tutorial-bubble');
  const cookies = page.getByRole('region', { name: 'Cookie consent' });
  const checklist = page.getByText('Getting Started', { exact: true });
  const mobile = page.getByRole('button', { name: 'Dismiss banner', exact: true });
  await expect(wizard).toBeVisible();
  await expect.poll(() => wizard.evaluate(element => element.contains(document.activeElement))).toBe(true);
  await expect(cookies).not.toBeVisible();
  await expect(checklist).not.toBeVisible();
  await expect(mobile).not.toBeVisible();
  await expect(tutorial).toHaveCount(0);

  await wizard.getByTestId('path-card-tour').tap();
  await expect(wizard).toHaveCount(0);
  await expect(tutorial.getByText('Welcome to SpawnForge', { exact: true })).toBeVisible();
  await tutorial.getByRole('button', { name: 'Next', exact: true }).tap();
  await expect(tutorial.getByText('Add a Cube', { exact: true })).toBeVisible();
  await expect(tutorial.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
  await expect(cookies).not.toBeVisible();
  await expect(checklist).not.toBeVisible();
  await expect(mobile).not.toBeVisible();

  // Use the app's actual IndexedDB recovery storage contract. Nothing is
  // downloaded from or deleted on a server; only this isolated browser entry.
  const sceneJson = JSON.stringify(emptySceneFile('Recovery fixture'));
  try {
    await page.evaluate(async ({ project, json }) => {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('forge-backup', 1);
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains('crash-backups')) request.result.createObjectStore('crash-backups');
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('crash-backups', 'readwrite');
          tx.objectStore('crash-backups').put(JSON.stringify({
            projectId: project, sceneJson: json, sceneName: 'Recovery fixture', savedAt: new Date().toISOString(),
          }), 'forge:autosave:' + project);
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => { db.close(); reject(tx.error); };
          tx.onabort = () => { db.close(); reject(tx.error); };
        };
      });
      const store = (window.__EDITOR_STORE as Store).getState();
      store.setAutoSaveEnabled(false);
      (window.__EDITOR_STORE as Store).setState({ lastCloudSave: null });
      store.setProjectId(project);
    }, { project: fixtureProject, json: sceneJson });

    const recovery = page.getByRole('dialog', { name: 'Unsaved work recovered' });
    await expect(recovery).toBeVisible();
    await expect.poll(() => recovery.evaluate(element => element.contains(document.activeElement))).toBe(true);
    await expect(tutorial).toHaveCount(0);
    await expect(page.getByTestId('tutorial-highlight')).toHaveCount(0);
    await expect(cookies).not.toBeVisible();
    await expect(checklist).not.toBeVisible();
    await expect(mobile).not.toBeVisible();

    // A hidden tutorial must not retreat on ArrowLeft or complete Add a Cube
    // on a real engine entity-created event while recovery owns the dialog.
    await page.keyboard.press('ArrowLeft');
    expect(await page.evaluate(() => window.__FORGE_DISPATCH?.('spawn_entity', {
      entityType: 'cube', name: 'Hidden tutorial action', id: 'hidden_tutorial_action',
    }))).toBe(true);
    await expect.poll(() => page.evaluate(() =>
      Object.hasOwn((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes, 'hidden_tutorial_action')
    )).toBe(true);
    // Observe beyond the tutorial's actual 500 ms auto-advance window; this
    // is a negative timer assertion, not a readiness delay.
    await page.evaluate(() => new Promise<void>(resolve => setTimeout(resolve, 600)));
    await expect(recovery).toBeVisible();
    await expect.poll(() => recovery.evaluate(element => element.contains(document.activeElement))).toBe(true);
    await expect(tutorial).toHaveCount(0);

    await recovery.getByRole('button', { name: 'Discard', exact: true }).tap();
    await expect(recovery).toHaveCount(0);
    await expect(tutorial.getByText('Add a Cube', { exact: true })).toBeVisible();
    await expect(tutorial.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
    expect(await page.evaluate(() => window.__FORGE_DISPATCH?.('spawn_entity', {
      entityType: 'cube', name: 'Visible tutorial action', id: 'visible_tutorial_action',
    }))).toBe(true);
    await expect(tutorial.getByText('Transform Your Entity', { exact: true })).toBeVisible();
  } finally {
    await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().setProjectId(null));
  }
});
