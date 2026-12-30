import { test, expect, type EditorPage } from '../fixtures/editor.fixture';

const CUBE = 'typed-cube';

async function dispatch(editor: EditorPage, command: string, payload: Record<string, unknown>) {
  expect(await editor.page.evaluate(({ command, payload }) =>
    window.__FORGE_DISPATCH?.(command, payload), { command, payload })).toBe(true);
}

async function selectCube(editor: EditorPage) {
  await expect.poll(() => editor.getStoreState(`sceneGraph.nodes.${CUBE}.entityId`)).toBe(CUBE);
  await dispatch(editor, 'select_entity', { entityId: CUBE, mode: 'replace' });
  await expect.poll(() => editor.getStoreState('primaryId')).toBe(CUBE);
}

/**
 * #10643: a field applies its value when it loses the focus, and Ctrl+S does not take the
 * focus away. The unit tests answer for the engine; whether the real one has the value when
 * it exports the scene shows only here.
 */
test('Ctrl+S saves the value that is still being typed @engine-smoke', async ({ page, editor }, testInfo) => {
  await editor.load();
  await dispatch(editor, 'spawn_entity', { entityType: 'cube', name: 'Typed Cube', id: CUBE });
  await selectCube(editor);

  const field = page.getByLabel('Position X', { exact: true });
  await field.fill('7.25');
  await expect(field).toBeFocused();
  const downloading = page.waitForEvent('download');
  await page.keyboard.press('Control+s');
  const file = testInfo.outputPath('typed.forge');
  await (await downloading).saveAs(file);

  await editor.load(); // opens the page again, with a new engine and none of the last one's state
  expect(await editor.getStoreState(`sceneGraph.nodes.${CUBE}`)).toBeUndefined();
  const choosing = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Load scene', exact: true }).click();
  await (await choosing).setFiles(file);
  await selectCube(editor);
  await expect(field).toHaveValue(/^7\.25/);
});
