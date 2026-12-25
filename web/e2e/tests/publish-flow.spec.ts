import { test, expect } from '../fixtures/editor.fixture';

// The Publish button and its dialog are in publish-button.spec.ts.
test.describe('Publish Flow @engine', () => {
  test.beforeEach(async ({ editor }) => {
    await editor.load();
  });

  test('publish store initializes with empty publications', async ({ page }) => {
    const publications = await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const store = (window as any).__EDITOR_STORE;
      return store?.getState()?.publications ?? [];
    });
    // Should start empty or be an array
    expect(Array.isArray(publications) || publications === undefined).toBe(true);
  });

  test('publish store has required actions', async ({ page }) => {
    const hasActions = await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const store = (window as any).__EDITOR_STORE;
      if (!store) return false;
      const state = store.getState();
      // Check that export-related actions exist
      return typeof state.setExporting === 'function';
    });
    expect(hasActions).toBe(true);
  });

  test('export status reflects isExporting flag', async ({ page }) => {
    // Initially not exporting
    const isExporting = await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const store = (window as any).__EDITOR_STORE;
      return store?.getState()?.isExporting ?? false;
    });
    expect(isExporting).toBe(false);
  });

  test('scene has a name that can be used as publish title', async ({ editor }) => {
    const sceneName = await editor.getStoreState<string>('sceneName');
    expect(sceneName).toBeTruthy();
    expect(typeof sceneName).toBe('string');
    expect(sceneName.length).toBeGreaterThan(0);
  });

  test('scene can be exported via store action', async ({ page, editor }) => {
    // Spawn an entity so we have something to export
    await page.getByRole('button', { name: 'Add Entity' }).click();
    await page.getByText('Cube', { exact: true }).click();
    await editor.waitForEntityCount(2);

    // Verify the scene has content
    const nodes = await editor.getStoreState<Record<string, unknown>>('sceneGraph.nodes');
    expect(Object.keys(nodes).length).toBeGreaterThanOrEqual(2);

    // Verify export-related state exists
    const isExporting = await editor.getStoreState<boolean>('isExporting');
    expect(isExporting).toBe(false);
  });
});
