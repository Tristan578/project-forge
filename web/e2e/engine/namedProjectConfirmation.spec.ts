import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS } from '../constants';

type Store = typeof useEditorStore;
const soon = { timeout: E2E_TIMEOUT_INTERACTION_MS };

test('named project recovery receives the actual engine replacement and graph before confirmation @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  const read = () => page.evaluate(() => {
    const state = (window.__EDITOR_STORE as Store).getState();
    return { project: state.projectId, revision: state.projectRevision,
      confirmed: state.confirmedGenerationProjectRevision, receipt: state.confirmedGenerationSceneRequestId,
      pending: state.pendingGenerationProjectRevision, error: state.sceneLoadError?.reason ?? null,
      loads: state.sceneLoadCount, entityIds: Object.keys(state.sceneGraph.nodes) };
  });
  const projectId = 'named-project-confirmation-probe';
  // No account or project server is used. The real editor engine receives the
  // malformed project-open and replacement commands through its own bridge.
  let mutations = 0;
  await page.context().route(url => url.pathname === `/api/projects/${projectId}` || url.pathname.startsWith(`/api/projects/${projectId}/`), async route => {
    if (route.request().method() !== 'GET') mutations += 1;
    await route.abort();
  });
  const entityId = await page.evaluate(() => {
    const state = (window.__EDITOR_STORE as Store).getState();
    state.setAutoSaveEnabled(false);
    const id = state.spawnEntity('cube', 'Outgoing scene probe', [0, 2, 0]);
    if (!id) throw new Error('Engine refused probe entity');
    return id;
  });
  await expect.poll(async () => (await read()).entityIds.includes(entityId), soon).toBe(true);
  const refused = await page.evaluate(id => {
    const state = (window.__EDITOR_STORE as Store).getState();
    state.setProjectId(id);
    return state.loadScene('{}', { deferUntilEngineAttaches: true, projectSet: 'own' });
  }, projectId);
  expect(refused).toBe(false);
  const blocked = await read();
  expect(blocked.project).toBe(projectId);
  expect(blocked.error).toBeTruthy();
  expect(blocked.confirmed).toBeNull();
  expect(blocked.receipt).toBeNull();
  expect(blocked.entityIds).toContain(entityId);

  // Mark the existing graph modified so the real toolbar presents its explicit
  // confirmation rather than silently taking the no-unsaved-data shortcut.
  await page.evaluate(() => {
    const state = (window.__EDITOR_STORE as Store).getState();
    state.setSceneModified(true);
    state.setOpenSceneModified(true);
  });
  await page.getByRole('button', { name: 'New scene', exact: true }).click();
  const confirm = page.getByRole('alertdialog').filter({ hasText: 'Replace the open scene with a new one?' });
  await expect(confirm).toBeVisible(soon);
  await confirm.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect.poll(async () => {
    const state = await read();
    return state.project === projectId && state.confirmed === state.revision && state.receipt !== null
      && state.error === null && state.pending === null && state.loads > blocked.loads && !state.entityIds.includes(entityId);
  }, soon).toBe(true);
  const beforeLayout = await read();
  await page.getByRole('button', { name: 'Layout', exact: true }).click();
  await page.getByRole('button', { name: /Scripting/ }).click();
  // Scripting deliberately opens Script Editor in front of the inactive Scene tab.
  const scriptTab = page.getByRole('tab', { name: 'Script Editor', exact: true });
  const sceneTab = page.getByRole('tab', { name: 'Scene', exact: true });
  const canvas = page.locator('canvas#game-canvas');
  await expect(scriptTab).toHaveAttribute('aria-selected', 'true', soon);
  await expect(sceneTab).toHaveAttribute('aria-selected', 'false', soon);
  await expect(canvas).toHaveCount(1, soon);
  await expect(canvas).toBeHidden(soon);
  await expect.poll(read, soon).toEqual(beforeLayout);
  await sceneTab.click();
  await expect(sceneTab).toHaveAttribute('aria-selected', 'true', soon);
  await expect(canvas).toBeVisible(soon);
  await expect.poll(read, soon).toEqual(beforeLayout);
  const newEntity = await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().spawnEntity('cube', 'Post-layout probe', [0, 2, 0]));
  expect(newEntity).toBeTruthy();
  await expect.poll(async () => (await read()).entityIds.includes(newEntity!), soon).toBe(true);
  const beforeCompact = await read();
  expect(beforeCompact.receipt).toBe(beforeLayout.receipt);
  const viewport = page.viewportSize();
  if (!viewport) throw new Error('Missing test viewport');
  await page.setViewportSize({ width: 900, height: viewport.height });
  await expect(canvas).toBeVisible(soon);
  await expect(page.getByRole('button', { name: 'Layout', exact: true })).toHaveCount(0);
  await expect.poll(read, soon).toEqual(beforeCompact);
  await page.setViewportSize(viewport);
  await expect(page.getByRole('button', { name: 'Layout', exact: true })).toBeVisible(soon);
  await expect(sceneTab).toBeVisible(soon);
  // Desktop restores the workspace; select Scene if the saved tab is inactive.
  if (await sceneTab.getAttribute('aria-selected') !== 'true') await sceneTab.click();
  await expect(sceneTab).toHaveAttribute('aria-selected', 'true', soon);
  await expect(canvas).toBeVisible(soon);
  await expect.poll(read, soon).toEqual(beforeCompact);
  expect(mutations).toBe(0);
});
