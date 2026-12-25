import { test, expect, type EditorPage } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_PIPELINE_LIVE_MS } from '../constants';
import { save } from '../lib/saveScene';

const row = (editor: EditorPage, id: string) => editor.page.locator(`[data-tree-entity-id="${id}"]`);

async function dispatch(editor: EditorPage, command: string, payload: Record<string, unknown>) {
  expect(await editor.page.evaluate(({ command, payload }) =>
    window.__FORGE_DISPATCH?.(command, payload), { command, payload })).toBe(true);
}

/** The objects of this test that are in `parent`, as the engine sends them. */
async function order(editor: EditorPage, parent: string | null) {
  const ids = await editor.getStoreState(parent ? `sceneGraph.nodes.${parent}.children` : 'sceneGraph.rootIds') as string[];
  return (ids ?? []).filter((id) => id.startsWith('order-'));
}

/**
 * #10709 and #10626: the systems that save and open a scene exist only in the browser build,
 * so that they keep the order shows only here.
 */
test('objects stay where they were arranged, also after undo, Play and opening the scene again @engine-smoke', async ({ page, editor }, testInfo) => {
  // Two engine boots and a game between them took a minute on a fast machine.
  test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS);
  await editor.load();
  // Different kinds have different components, which used to decide the row.
  const kinds = { 'order-a': 'cube', 'order-b': 'point_light', 'order-c': 'sphere', 'order-d': 'cube' };
  for (const [id, entityType] of Object.entries(kinds)) await dispatch(editor, 'spawn_entity', { entityType, name: id, id });
  for (const id of ['order-x', 'order-y', 'order-z']) await dispatch(editor, 'spawn_entity', { entityType: 'cube', name: id, id });
  await expect.poll(() => order(editor, null)).toEqual([...Object.keys(kinds), 'order-x', 'order-y', 'order-z']);
  for (const id of ['order-y', 'order-z', 'order-x']) await dispatch(editor, 'reparent_entity', { entityId: id, newParentId: 'order-c' });
  await expect.poll(() => order(editor, 'order-c')).toEqual(['order-y', 'order-z', 'order-x']);

  await row(editor, 'order-d').focus();
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(() => order(editor, null)).toEqual(['order-a', 'order-b', 'order-d', 'order-c']);
  await row(editor, 'order-d').focus();
  await page.keyboard.press('Alt+ArrowUp');
  const arranged = ['order-a', 'order-d', 'order-b', 'order-c'];
  await expect.poll(() => order(editor, null)).toEqual(arranged);

  await dispatch(editor, 'delete_entities', { entityIds: ['order-d'] });
  await expect.poll(() => order(editor, null)).toEqual(['order-a', 'order-b', 'order-c']);
  await dispatch(editor, 'undo', {});
  await expect.poll(() => order(editor, null)).toEqual(arranged);
  await dispatch(editor, 'play', {});
  await expect.poll(() => editor.getStoreState('engineMode')).toBe('play');
  // The recovery copy is saved while the game runs too, from what the engine remembers of the scene.
  const { entities } = JSON.parse(await save(page)) as { entities: { entityId: string }[] };
  expect(entities.map(({ entityId }) => entityId).filter((id) => id.startsWith('order-')))
    .toEqual([...arranged, 'order-y', 'order-z', 'order-x']);
  await dispatch(editor, 'stop', {});
  await expect.poll(() => editor.getStoreState('engineMode')).toBe('edit');
  expect(await order(editor, null)).toEqual(arranged);

  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const file = testInfo.outputPath('order.forge');
  await (await downloading).saveAs(file);

  await editor.load(); // a new engine, with none of the last one's state
  expect(await order(editor, null)).toEqual([]);
  const choosing = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Load scene', exact: true }).click();
  await (await choosing).setFiles(file);
  await expect.poll(() => order(editor, null)).toEqual(arranged);
  await expect.poll(() => order(editor, 'order-c')).toEqual(['order-y', 'order-z', 'order-x']);
});
