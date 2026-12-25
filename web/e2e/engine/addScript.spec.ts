import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_WASM_MS } from '../constants';

type Store = typeof useEditorStore;
const WALKER = 'walker';

/** Where the engine has the object, asked of the engine itself. */
async function positionX(page: Page): Promise<number | undefined> {
  await page.evaluate((entityId) => window.__FORGE_DISPATCH?.('get_entity_details', { entityId }), WALKER);
  return page.evaluate((entityId) => window.__FORGE_READ_ENTITY_OBSERVATION?.(entityId)?.transform?.position[0], WALKER);
}

/**
 * #10689: the start script says "Take away the two slashes on the next line to make it move". Whoever
 * does exactly that and presses Play has not been told to save, so it has to move without saving.
 */
test('Add Script, take away the two slashes, press Play: the object moves @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  await page.evaluate((id) => {
    // Without a goal, Play refuses a scene that is not a sandbox.
    (window.__EDITOR_STORE as Store).getState().setCompletionMode('sandbox');
    window.__FORGE_DISPATCH?.('spawn_entity', { entityType: 'cube', name: 'Walker', id });
  }, WALKER);
  await expect.poll(() => editor.getStoreState(`sceneGraph.nodes.${WALKER}.entityId`)).toBe(WALKER);
  await page.evaluate((id) => window.__FORGE_DISPATCH?.('select_entity', { entityId: id, mode: 'replace' }), WALKER);
  await expect.poll(() => editor.getStoreState('primaryId')).toBe(WALKER);
  await expect.poll(() => positionX(page)).toBe(0);

  await page.getByRole('button', { name: 'Add Script', exact: true }).first().click();
  const code = page.locator('.monaco-editor .view-lines');
  // Its files compete with the software renderer for the processor.
  await expect(code).toContainText('// forge.translate(', { timeout: E2E_TIMEOUT_WASM_MS });
  await expect(page.locator('.monaco-editor').first()).toHaveClass(/focused/);
  // The line stands above the closing brace and the empty last line.
  await page.keyboard.press('Control+End');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Home');
  for (const _slashOrSpace of '// ') await page.keyboard.press('Delete');
  await expect(code).not.toContainText('// forge.translate(');
  await expect(page.getByText('unsaved', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: /^Play/ }).first().click();
  await expect.poll(() => editor.getStoreState('engineMode')).toBe('play');
  await expect.poll(() => positionX(page), 'the object moves to the right').toBeGreaterThan(0.2);
  const logs = await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().scriptLogs.map((log) => log.message));
  expect(logs).toContain('Walker is ready!');
});
