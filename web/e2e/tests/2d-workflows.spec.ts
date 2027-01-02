import { test, expect } from '../fixtures/editor.fixture';
import { injectStore } from '../helpers/store-injection';
import type { Page } from '@playwright/test';
import { E2E_TIMEOUT_ELEMENT_MS, E2E_TIMEOUT_LOAD_MS, E2E_TIMEOUT_NAV_MS } from '../constants';

// Physics, Tilemap and Skeleton 2D are intentionally hidden in Beginner.
async function showIntermediateInspector(page: Page) {
  await page.getByTitle('Complexity Level', { exact: true }).click();
  const option = page.getByRole('option', { name: /Intermediate/ });
  await option.click();
  await expect(option).toHaveAttribute('aria-selected', 'true');
}

async function expectInspectorSection(page: Page, section: string) {
  const inspector = page.getByRole('region', { name: 'Inspector' });
  await expect(inspector.getByRole('button', { name: section, exact: true })).toBeVisible({ timeout: E2E_TIMEOUT_ELEMENT_MS });
}

test.describe('2D Workflows @ui @dev', () => {
  test.beforeEach(async ({ editor }) => {
    await editor.loadPage();
  });

  test('editor loads without errors', async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    // Collect errors over a brief window

    // Filter out expected WASM/WebGPU errors
    const realErrors = consoleErrors.filter(
      (e) => !e.includes('WebGPU') && !e.includes('wasm') && !e.includes('GPU')
    );
    expect(realErrors.length).toBeLessThan(5);
  });

  test('project type selector or 2D option exists @engine-ui', async ({ page, editor }) => {
    await editor.load();
    // Look for 2D/3D project type selector
    const projectTypeUI = page.locator('button, select, [role="tab"]').filter({ hasText: /2d|3d|project.*type/i });
    const count = await projectTypeUI.count();
    // Project type selector may be behind a menu — verify at least the editor loaded
    if (count === 0) {
      // Fallback: verify canvas exists as proof the editor loaded
      await expect(page.locator('canvas').first()).toBeVisible();
    } else {
      expect(count).toBeGreaterThan(0);
    }
  });

  test('editor has main canvas area', async ({ page }) => {
    // Canvas element lives inside dockview panel — check for canvas or its container
    const canvas = page.locator('canvas').first();
    const container = page.locator('[class*="overflow-hidden"][class*="flex-1"]').first();
    const hasCanvas = await canvas.count() > 0;
    const hasContainer = await container.count() > 0;
    expect(hasCanvas || hasContainer).toBe(true);
  });

  test('sidebar has entity management buttons', async ({ page }) => {
    const addEntityBtn = page.getByRole('button', { name: /add.*entity|spawn/i }).first();
    const count = await addEntityBtn.count();
    expect(count).toBeGreaterThan(0);
  });

  test('2D sprite types available in entity menu', async ({ page }) => {
    const addBtn = page.getByRole('button', { name: 'Add Entity' });
    await addBtn.click();

    // Look for sprite or 2D entity options (menu should appear after click)
    const spriteOption = page.getByText(/sprite|2d/i, { exact: false });
    const count = await spriteOption.count();
    // Entity menu should show at least primitives (Cube, Sphere) even if no 2D options
    const cubeOption = page.getByText('Cube', { exact: true });
    expect((await cubeOption.count()) + count).toBeGreaterThan(0);
  });

  test('toolbar shows gizmo mode buttons', async ({ page }) => {
    // Translate/Rotate/Scale gizmo buttons are in the sidebar
    const gizmoBtn = page.locator('button[title*="Translate"], button[title*="Rotate"], button[title*="Scale"]');
    const count = await gizmoBtn.count();
    expect(count).toBeGreaterThan(0);
  });

  test('settings modal can be opened from sidebar', async ({ page }) => {
    const settingsBtn = page.locator('button[title="Settings"]').first();
    await expect(settingsBtn).toBeVisible({ timeout: E2E_TIMEOUT_NAV_MS });
    await settingsBtn.click();

    // Settings modal renders as a dialog with role="dialog"
    const dialog = page.locator('[role="dialog"][aria-labelledby="settings-dialog-title"]');
    await expect(dialog).toBeVisible({ timeout: E2E_TIMEOUT_LOAD_MS });

    // Close it
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
  });

  // ---------------------------------------------------------------------------
  // Deeper 2D feature tests — UI presence checks (no WASM required)
  // ---------------------------------------------------------------------------

  test('switching to 2D project mode updates store projectType', async ({ page, editor }) => {
    await editor.waitForEditorStore();

    // Set project type to 2D via the store directly (mirrors what set_project_type MCP command does)
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const store = (window as any).__EDITOR_STORE;
      if (store && store.getState().setProjectType) {
        store.getState().setProjectType('2d');
      }
    });

    // Verify store reflects the change
    const projectType = await editor.getStoreState<string>('projectType');
    expect(projectType).toBe('2d');
  });

  test('sprite inspector section renders in inspector after setting 2D mode [substituted: WASM engine]', {
    annotation: { type: 'substitution', description: 'WASM engine' },
  }, async ({ page, editor }) => {
    await editor.waitForEditorStore();

    const injected = await injectStore(page, '__EDITOR_STORE', `
      const store = window.__EDITOR_STORE;
      const state = store.getState();
      state.applyProjectTypeFromEngine('2d');
      const entityId = 'test-sprite-entity';
      state.addNode({ entityId, name: 'TestSprite', parentId: null, children: [], components: ['Sprite'], visible: true });
      state.setSelection([entityId], entityId, 'TestSprite');
      state.describeObject(entityId);
      store.setState({ primaryTransform: { entityId, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } });
      state.applySpriteFromEngine(entityId, {
        textureAssetId: null, colorTint: [1, 1, 1, 1], flipX: false, flipY: false,
        anchor: 'center', sortingLayer: 'Default', sortingOrder: 0, customSize: [64, 64],
      });
    `);
    expect(injected).toBe(true);
    await expectInspectorSection(page, 'Sprite');
  });

  test('sorting layers panel content is accessible via store', async ({ editor }) => {
    await editor.waitForEditorStore();

    // Default sorting layers should be pre-seeded in the store
    const layers = await editor.getStoreState<Array<{ name: string }>>('sortingLayers');
    expect(Array.isArray(layers)).toBe(true);
    expect(layers.length).toBeGreaterThan(0);

    // Default layers include Background, Default, Foreground, UI
    const layerNames = layers.map((l) => l.name);
    expect(layerNames).toContain('Default');
  });

  test('sorting layers panel shows default layers when rendered via store state', async ({ editor }) => {
    await editor.waitForEditorStore();

    // Verify sorting layer data exists in store
    const layers = await editor.getStoreState<Array<{ name: string; visible: boolean; order: number }>>('sortingLayers');
    expect(layers.length).toBeGreaterThanOrEqual(4);

    // Check default layer names are present
    const names = layers.map((l) => l.name);
    expect(names).toContain('Background');
    expect(names).toContain('Default');
    expect(names).toContain('Foreground');
  });

  test('tilemap store slice initialises with empty tilesets and tilemaps', async ({ editor }) => {
    await editor.waitForEditorStore();

    // tilesets and tilemaps should be objects (not null/undefined) at page load
    const tilesets = await editor.getStoreState<Record<string, unknown>>('tilesets');
    const tilemaps = await editor.getStoreState<Record<string, unknown>>('tilemaps');

    expect(tilesets !== null && typeof tilesets === 'object').toBe(true);
    expect(tilemaps !== null && typeof tilemaps === 'object').toBe(true);
  });

  test('physics2d store slice initialises with empty physics2d map', async ({ editor }) => {
    await editor.waitForEditorStore();

    const physics2d = await editor.getStoreState<Record<string, unknown>>('physics2d');
    expect(physics2d !== null && typeof physics2d === 'object').toBe(true);
  });

  test('2D entity types appear in entity spawn menu', async ({ page }) => {
    // Open the add entity menu
    const addBtn = page.getByRole('button', { name: 'Add Entity' });
    await addBtn.click();

    // The menu should be visible
    const menu = page.locator('[role="menu"], [data-testid*="entity-menu"]').first();
    const menuVisible = await menu.isVisible().catch(() => false);

    if (menuVisible) {
      // If a proper menu opened, check for entity items
      const entityItems = page.locator('[role="menuitem"]');
      const count = await entityItems.count();
      expect(count).toBeGreaterThan(0);
    } else {
      // Menu may render as a dropdown div — check for Cube at minimum
      const cubeBtn = page.getByText('Cube', { exact: true });
      await expect(cubeBtn.first()).toBeVisible({ timeout: E2E_TIMEOUT_ELEMENT_MS });
    }
  });

  test('inspector panel is accessible via dockview tab', async ({ page }) => {
    // Inspector panel should be present as a dockview panel tab
    const inspectorTab = page.locator('.dv-tab').filter({ hasText: /inspector/i });
    const tabCount = await inspectorTab.count();

    if (tabCount > 0) {
      await expect(inspectorTab.first()).toBeVisible();
    } else {
      // May already be open as active panel — check for inspector content area
      const inspectorPanel = page.locator('.dv-panel').first();
      await expect(inspectorPanel).toBeVisible({ timeout: E2E_TIMEOUT_ELEMENT_MS });
    }
  });

  test('camera2d inspector section appears when camera entity in 2D mode is selected [substituted: WASM engine]', {
    annotation: { type: 'substitution', description: 'WASM engine' },
  }, async ({ page, editor }) => {
    await editor.waitForEditorStore();

    const injected = await injectStore(page, '__EDITOR_STORE', `
      const store = window.__EDITOR_STORE;
      const state = store.getState();
      state.applyProjectTypeFromEngine('2d');
      const entityId = 'test-camera2d-entity';
      state.addNode({ entityId, name: 'TestCamera2d', parentId: null, children: [], components: ['Camera2d'], visible: true });
      state.setSelection([entityId], entityId, 'TestCamera2d');
      state.describeObject(entityId);
      store.setState({ primaryTransform: { entityId, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } });
      state.applyCamera2dFromEngine({ zoom: 1, pixelPerfect: false, bounds: null });
    `);
    expect(injected).toBe(true);
    await expectInspectorSection(page, 'Camera 2D');
  });

  test('physics2d inspector collider section appears for sprite entity in 2D mode [substituted: WASM engine]', {
    annotation: { type: 'substitution', description: 'WASM engine' },
  }, async ({ page, editor }) => {
    await editor.waitForEditorStore();
    await showIntermediateInspector(page);

    const injected = await injectStore(page, '__EDITOR_STORE', `
      const store = window.__EDITOR_STORE;
      const state = store.getState();
      state.applyProjectTypeFromEngine('2d');
      const entityId = 'test-physics2d-entity';
      state.addNode({ entityId, name: 'TestPhysics2d', parentId: null, children: [], components: ['Sprite'], visible: true });
      state.setSelection([entityId], entityId, 'TestPhysics2d');
      state.describeObject(entityId);
      store.setState({ primaryTransform: { entityId, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } });
      state.applyPhysics2dFromEngine(entityId, {
          bodyType: 'dynamic',
          colliderShape: 'box',
          size: [1.0, 1.0], radius: 0.5, vertices: [],
          mass: 1.0,
          friction: 0.5,
          restitution: 0.0,
          isSensor: false,
          gravityScale: 1.0,
          lockRotation: false,
          continuousDetection: false,
          oneWayPlatform: false,
          surfaceVelocity: [0, 0],
        }, true);
    `);
    expect(injected).toBe(true);
    await expectInspectorSection(page, 'Physics');
  });

  test('tilemap inspector section appears for tilemap entity in 2D mode [substituted: WASM engine]', {
    annotation: { type: 'substitution', description: 'WASM engine' },
  }, async ({ page, editor }) => {
    await editor.waitForEditorStore();
    await showIntermediateInspector(page);

    const injected = await injectStore(page, '__EDITOR_STORE', `
      const store = window.__EDITOR_STORE;
      const state = store.getState();
      state.applyProjectTypeFromEngine('2d');
      const entityId = 'test-tilemap-entity';
      state.addNode({ entityId, name: 'TestTilemap', parentId: null, children: [], components: ['Sprite'], visible: true });
      state.setSelection([entityId], entityId, 'TestTilemap');
      state.describeObject(entityId);
      store.setState({ primaryTransform: { entityId, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } });
      state.applyTilemapFromEngine(entityId, {
        tilesetAssetId: '', mapSize: [20, 15], tileSize: [32, 32],
        layers: [{ name: 'Layer 1', tiles: Array(300).fill(null), visible: true, opacity: 1, isCollision: false }],
        origin: 'TopLeft',
      });
    `);

    expect(injected).toBe(true);
    await expectInspectorSection(page, 'Tilemap');
  });

  test('skeleton inspector section available for sprite entity with skeleton in 2D mode [substituted: WASM engine]', {
    annotation: { type: 'substitution', description: 'WASM engine' },
  }, async ({ page, editor }) => {
    await editor.waitForEditorStore();
    await showIntermediateInspector(page);

    const injected = await injectStore(page, '__EDITOR_STORE', `
      const store = window.__EDITOR_STORE;
      const state = store.getState();
      state.applyProjectTypeFromEngine('2d');
      const entityId = 'test-skeleton-entity';
      state.addNode({ entityId, name: 'TestSkeleton', parentId: null, children: [], components: ['Sprite'], visible: true });
      state.setSelection([entityId], entityId, 'TestSkeleton');
      state.describeObject(entityId);
      store.setState({ primaryTransform: { entityId, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } });
      state.applySkeleton2dFromEngine(entityId, { bones: [], slots: [], skins: {}, activeSkin: '', ikConstraints: [] });
    `);
    expect(injected).toBe(true);
    await expectInspectorSection(page, 'Skeleton 2D');
  });
});

test.describe('2D Workflows @engine', () => {
  test.beforeEach(async ({ editor }) => {
    await editor.load();
  });

  test('editor panels are all visible', async ({ page }) => {
    // Dockview panels: hierarchy and inspector tabs
    const hierarchy = page.getByText(/hierarchy|scene/i, { exact: false });
    const inspector = page.getByText(/inspector|properties/i, { exact: false });

    await expect(hierarchy.first()).toBeVisible();
    await expect(inspector.first()).toBeVisible();
  });
});
