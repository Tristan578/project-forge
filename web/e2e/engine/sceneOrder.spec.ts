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

const spawn = (editor: EditorPage, id: string, entityType = 'cube') => dispatch(editor, 'spawn_entity', { entityType, name: id, id });
const move = (editor: EditorPage, entityId: string, newParentId: string | null, insertIndex: number) =>
  dispatch(editor, 'reparent_entity', { entityId, newParentId, insertIndex });

/** Open a scene the way a person does. */
async function open(editor: EditorPage, scene: Record<string, unknown>) {
  const choosing = editor.page.waitForEvent('filechooser');
  await editor.page.getByRole('button', { name: 'Load scene', exact: true }).click();
  await (await choosing).setFiles({ name: 'order.forge', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(scene)) });
}

/**
 * #10709 and #10626: the systems that save and open a scene exist only in the browser build,
 * so that they keep the order shows only here. The order is the reverse of the one in which
 * the objects are made: that is the one a scene has when nothing sorts it.
 */
test('objects stay where they were arranged, also after undo, Play and opening the scene again @engine-smoke', async ({ page, editor }) => {
  // Two engine boots and a game between them took a minute on a fast machine.
  test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS);
  await editor.load();
  // Different kinds have different components, which used to decide the row.
  const kinds = { 'order-a': 'cube', 'order-b': 'point_light', 'order-c': 'sphere', 'order-d': 'cube' };
  for (const [id, entityType] of Object.entries(kinds)) await spawn(editor, id, entityType);
  await expect.poll(() => order(editor, null)).toEqual(Object.keys(kinds));
  for (const id of ['order-x', 'order-y', 'order-z']) {
    await spawn(editor, id);
    await move(editor, id, 'order-c', 0);
  }
  await expect.poll(() => order(editor, 'order-c')).toEqual(['order-z', 'order-y', 'order-x']);

  for (const next of [['order-a', 'order-b', 'order-d', 'order-c'], ['order-a', 'order-d', 'order-b', 'order-c'], ['order-d', 'order-a', 'order-b', 'order-c']]) {
    await row(editor, 'order-d').focus();
    await page.keyboard.press('Alt+ArrowUp');
    await expect.poll(() => order(editor, null)).toEqual(next);
  }
  // Above everything else, the editor camera too, which is not in the saved scene.
  await move(editor, 'order-d', null, 0);
  const firstRow = async () => (await editor.getStoreState('sceneGraph.rootIds') as string[])[0];
  await expect.poll(firstRow).toBe('order-d');
  const arranged = ['order-d', 'order-a', 'order-b', 'order-c'];

  await dispatch(editor, 'delete_entities', { entityIds: ['order-d'] });
  await expect.poll(() => order(editor, null)).toEqual(['order-a', 'order-b', 'order-c']);
  await dispatch(editor, 'undo', {});
  await expect.poll(() => order(editor, null)).toEqual(arranged);

  const saved = async () => {
    const scene = JSON.parse(await save(page)) as { entities: { entityId: string }[] };
    expect(scene.entities.map(({ entityId }) => entityId).filter((id) => id.startsWith('order-')))
      .toEqual([...arranged, 'order-z', 'order-y', 'order-x']);
    return scene;
  };
  const scene = await saved();
  await dispatch(editor, 'play', {});
  await expect.poll(() => editor.getStoreState('engineMode')).toBe('play');
  // The recovery copy is saved while the game runs too, from what the engine remembers of the scene.
  await saved();
  await dispatch(editor, 'stop', {});
  await expect.poll(() => editor.getStoreState('engineMode')).toBe('edit');
  expect(await order(editor, null)).toEqual(arranged);

  await editor.load(); // a new engine, with none of the last one's state
  expect(await order(editor, null)).toEqual([]);
  await open(editor, scene);
  await expect.poll(() => order(editor, null)).toEqual(arranged);
  await expect.poll(() => order(editor, 'order-c')).toEqual(['order-z', 'order-y', 'order-x']);
  expect(await firstRow()).toBe('order-d');
});

/** The ids are the same, so the order of the scene before would still fit. */
test('another scene does not take over the order of the one before @engine-smoke', async ({ editor }) => {
  await editor.load();
  for (const id of ['order-a', 'order-b']) await spawn(editor, id);
  await expect.poll(() => order(editor, null)).toEqual(['order-a', 'order-b']);
  const scene = JSON.parse(await save(editor.page)) as { entities: { entityId: string }[] };
  await open(editor, { ...scene, entities: scene.entities.toReversed() });
  await expect.poll(() => order(editor, null)).toEqual(['order-b', 'order-a']);

  await dispatch(editor, 'new_scene', {});
  await expect.poll(() => order(editor, null)).toEqual([]);
  for (const id of ['order-a', 'order-b']) await spawn(editor, id);
  await expect.poll(() => order(editor, null)).toEqual(['order-a', 'order-b']);
});
