import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS, E2E_TIMEOUT_WASM_MS } from '../constants';
import { save } from '../lib/saveScene';

type Store = typeof useEditorStore;
interface SavedEntity {
  entityId: string;
  name: string;
  parentId: string | null;
  transform: { position: number[] };
  proceduralMeshData?: { positions: number[][] };
  csgMeshData?: { positions: number[][] };
}

const soon = { timeout: E2E_TIMEOUT_INTERACTION_MS };

/** What the engine would save, by name. */
async function saved(page: Page): Promise<Record<string, SavedEntity>> {
  const { entities } = JSON.parse(await save(page)) as { entities: SavedEntity[] };
  return Object.fromEntries(entities.map((entity) => [entity.name, entity]));
}

/** The parent of every object by name, as the hierarchy panel shows it. */
const parents = (page: Page) => page.evaluate(() => {
  const { nodes } = (window.__EDITOR_STORE as Store).getState().sceneGraph;
  return Object.fromEntries(Object.values(nodes).map(({ name, parentId }) => [name, parentId ? nodes[parentId].name : null]));
});

const range = (points: number[][], axis: number) => {
  const values = points.map((point) => point[axis]);
  return [Math.min(...values), Math.max(...values)];
};

// #10607. The systems that merge and cut are in the bridge, which no native test compiles.
for (const merge of ['combine', 'union'] as const) {
  test(`${merge} moves the children of its sources to the result, and undo puts everything back @engine-smoke`, async ({ page, editor }) => {
    const act = (name: 'undo' | 'redo') => page.evaluate((action) => (window.__EDITOR_STORE as Store).getState()[action](), name);

    await editor.load();
    const others = await parents(page);
    // Shelf at 10 holds Box, one unit further. Box is a source and holds Cup.
    const ids = await page.evaluate(() => {
      const { spawnEntity } = (window.__EDITOR_STORE as Store).getState();
      return ([['Shelf', 10], ['Box', 1], ['Cup', 2], ['Tray', 11.5]] as const).map(([name, x]) => {
        const id = spawnEntity('cube', name, [x, 0, 0]);
        if (!id) throw new Error(`The engine did not spawn ${name}`);
        return id;
      });
    });
    await expect.poll(() => parents(page), soon).toMatchObject({ Shelf: null, Box: null, Cup: null, Tray: null });
    await page.evaluate(([shelf, box, cup]) => {
      const { reparentEntity } = (window.__EDITOR_STORE as Store).getState();
      reparentEntity(box, shelf);
      reparentEntity(cup, box);
    }, ids);
    const whole = { ...others, Shelf: null, Box: 'Shelf', Cup: 'Box', Tray: null };
    await expect.poll(() => parents(page), soon).toEqual(whole);
    const before = await saved(page);

    // The way the editor sends them: without a choice about the sources.
    await page.evaluate(([, box, , tray, kind]) => {
      const state = (window.__EDITOR_STORE as Store).getState();
      if (kind === 'combine') state.combineMeshes([box, tray]);
      else state.csgUnion(box, tray);
    }, [...ids, merge]);
    const result = merge === 'combine' ? 'Combined Mesh' : 'Union Result';
    const merged = { ...others, Shelf: null, Cup: result, [result]: null };
    await expect.poll(() => parents(page), soon).toEqual(merged);

    const after = await saved(page);
    // Cup stays at 10 + 1 + 2, and the shape covers Box at 11 and Tray at 11.5.
    expect(after.Cup.transform.position[0]).toBeCloseTo(13, 3);
    const shape = (after[result].proceduralMeshData ?? after[result].csgMeshData)!;
    const [low, high] = range(shape.positions, 0);
    expect(low).toBeCloseTo(10.5, 3);
    expect(high).toBeCloseTo(12, 3);

    await act('undo');
    await expect.poll(() => parents(page), soon).toEqual(whole);
    const undone = await saved(page);
    for (const name of ['Shelf', 'Box', 'Cup', 'Tray']) {
      expect(undone[name].transform).toEqual(before[name].transform);
    }

    await act('redo');
    await expect.poll(() => parents(page), soon).toEqual(merged);
    expect((await saved(page)).Cup.transform.position[0]).toBeCloseTo(13, 3);

    // When the sources stay, undo must not add a second copy of them. The copies would
    // share an id, so only the engine's own list shows them.
    await act('undo');
    await expect.poll(() => parents(page), soon).toEqual(whole);
    await page.evaluate(([, box, , tray, kind]) => {
      const state = (window.__EDITOR_STORE as Store).getState();
      if (kind === 'combine') state.combineMeshes([box, tray], false);
      else state.csgUnion(box, tray, false);
    }, [...ids, merge]);
    await expect.poll(() => parents(page), soon).toEqual({ ...whole, [result]: null });
    await act('undo');
    await expect.poll(() => parents(page), soon).toEqual(whole);
    const { entities } = JSON.parse(await save(page)) as { entities: SavedEntity[] };
    expect(entities.filter(({ name }) => ['Shelf', 'Box', 'Cup', 'Tray'].includes(name))).toHaveLength(4);

    if (merge === 'combine') {
      // A light has no shape. It is not used up, and the author is told.
      const lamp = await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().spawnEntity('point_light', 'Lamp', [3, 3, 3]));
      if (!lamp) throw new Error('The engine did not spawn Lamp');
      await expect.poll(() => parents(page), soon).toEqual({ ...whole, Lamp: null });
      await page.evaluate((all) => (window.__EDITOR_STORE as Store).getState().combineMeshes(all), [lamp, ids[1], ids[3]]);
      await expect.poll(() => parents(page), soon).toEqual({ ...merged, Lamp: null });
      await expect(page.getByText('Not combined: Lamp.', { exact: false })).toBeVisible(soon);
      await act('undo');
      await expect.poll(() => parents(page), soon).toEqual({ ...whole, Lamp: null });
      const lamps = (JSON.parse(await save(page)) as { entities: SavedEntity[] }).entities.filter(({ name }) => name === 'Lamp');
      expect(lamps.map(({ entityId }) => entityId)).toEqual([lamp]);
      return;
    }
    // Box covers 10.5 to 11.5 and Tray 11 to 12.
    for (const [cut, name, from, to] of [['csgSubtract', 'Subtract Result', 10.5, 11], ['csgIntersect', 'Intersect Result', 11, 11.5]] as const) {
      await page.evaluate(([action, box, tray]) => (window.__EDITOR_STORE as Store).getState()[action](box, tray), [cut, ids[1], ids[3]] as const);
      await expect.poll(() => parents(page), soon).toEqual({ ...others, Shelf: null, Cup: name, [name]: null });
      const cutScene = await saved(page);
      expect(cutScene.Cup.transform.position[0]).toBeCloseTo(13, 3);
      const [left, right] = range(cutScene[name].csgMeshData!.positions, 0);
      expect(left).toBeCloseTo(from, 3);
      expect(right).toBeCloseTo(to, 3);
      await act('undo');
      await expect.poll(() => parents(page), soon).toEqual(whole);
    }
  });
}

/** A real .glb with one triangle on a node that an animation moves. */
function triangleGlb(): string {
  const points = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  const times = Buffer.from(new Float32Array([0, 1]).buffer);
  const places = Buffer.from(new Float32Array([0, 0, 0, 0, 1, 0]).buffer);
  const data = Buffer.concat([points, times, places]);
  const pad = (bytes: Buffer, fill: number) => Buffer.concat([bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4, fill)]);
  const json = pad(Buffer.from(JSON.stringify({
    asset: { version: '2.0' },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    animations: [{
      name: 'Hop',
      channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }],
      samplers: [{ input: 1, output: 2, interpolation: 'LINEAR' }],
    }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1] },
      { bufferView: 2, componentType: 5126, count: 2, type: 'VEC3' },
    ],
    bufferViews: [
      { buffer: 0, byteLength: points.length },
      { buffer: 0, byteOffset: points.length, byteLength: times.length },
      { buffer: 0, byteOffset: points.length + times.length, byteLength: places.length },
    ],
    buffers: [{ byteLength: data.length }],
  })), 0x20);
  const words = (...values: number[]) => Buffer.from(new Uint32Array(values).buffer);
  return Buffer.concat([
    words(0x46546c67, 2, 12 + 8 + json.length + 8 + data.length),
    words(json.length, 0x4e4f534a), json, words(data.length, 0x004e4942), data,
  ]).toString('base64');
}

// #10635. A model has no mesh on the object that the author selects: its meshes are on parts below it.
test('a merge or a cut without two shapes changes nothing and says why @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  // The engine reports an animation when it finds the player on a part of the model. So
  // a report proves that the parts are there.
  const animated = await page.evaluateHandle(() => {
    const ids = new Set<string>();
    (window.__EDITOR_STORE as Store).subscribe(({ primaryAnimation }) => { if (primaryAnimation) ids.add(primaryAnimation.entityId); });
    return ids;
  });
  await page.evaluate((glb) => {
    const { spawnEntity, importGltf } = (window.__EDITOR_STORE as Store).getState();
    spawnEntity('cube', 'Box', [1, 0, 0]);
    spawnEntity('point_light', 'Lamp', [3, 3, 3]);
    for (const name of ['Robot', 'Car']) {
      const answer = importGltf(glb, name);
      if (!answer.success) throw new Error(`The engine refused ${name}: ${answer.error}`);
    }
  }, triangleGlb());
  await expect.poll(() => parents(page), soon).toMatchObject({ Box: null, Lamp: null, Robot: null, Car: null });
  await expect.poll(() => animated.evaluate((ids) => {
    const { nodes } = (window.__EDITOR_STORE as Store).getState().sceneGraph;
    return [...ids].map((id) => nodes[id]?.name).sort();
  }), soon).toEqual(['Car', 'Robot']);
  const before = await parents(page);

  const run = (action: 'combineMeshes' | 'csgUnion' | 'csgSubtract' | 'csgIntersect', a: string, b: string) => page.evaluate(([name, ...wanted]) => {
    const state = (window.__EDITOR_STORE as Store).getState();
    const [first, second] = wanted.map((one) => {
      const node = Object.values(state.sceneGraph.nodes).find((n) => n.name === one);
      if (!node) throw new Error(`No ${one}`);
      return node.entityId;
    });
    if (name === 'combineMeshes') state.combineMeshes([first, second]);
    else state[name](first, second);
  }, [action, a, b] as const);

  for (const [action, a, b, reason] of [
    ['csgUnion', 'Box', 'Lamp', '"Lamp" has no shape of its own.'],
    ['csgSubtract', 'Box', 'Robot', '"Robot" has no shape of its own.'],
    ['csgIntersect', 'Robot', 'Car', '"Robot", "Car" have no shape of their own.'],
    ['combineMeshes', 'Car', 'Robot', '"Car", "Robot" have no shape of their own.'],
    ['combineMeshes', 'Box', 'Car', '"Car" has no shape of its own.'],
  ] as const) {
    await run(action, a, b);
    await expect(page.getByText(reason, { exact: false }).last(), `${action} ${a} ${b}`).toBeVisible(soon);
    expect(await parents(page), `${action} ${a} ${b}`).toEqual(before);
  }
  // The answer brings back the id of the request. The assistant waits for that.
  const answered = page.waitForEvent('console', { predicate: (line) => line.text().includes('live-request-1'), ...soon });
  await page.evaluate(() => {
    const { sceneGraph, csgUnion } = (window.__EDITOR_STORE as Store).getState();
    const id = (wanted: string) => Object.values(sceneGraph.nodes).find(({ name }) => name === wanted)!.entityId;
    csgUnion(id('Box'), id('Lamp'), false, undefined, 'live-request-1');
  });
  expect((await answered).text()).toContain('CSG refused: "Lamp" has no shape of its own.');
  // An object cannot be cut with itself, and Combine counts it once.
  await run('csgSubtract', 'Box', 'Box');
  await expect(page.getByText('Choose two different objects.').last()).toBeVisible(soon);
  await run('combineMeshes', 'Box', 'Box');
  await expect(page.getByText('Combine needs at least two objects with a shape.', { exact: true }).last()).toBeVisible(soon);
  expect(await parents(page)).toEqual(before);
  expect(await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().undoDescription)).not.toMatch(/Combine|CSG/i);
});

/** How bright the middle of the picture is, from 0 to 255. */
async function brightness(page: Page): Promise<number> {
  const canvas = page.locator('#game-canvas');
  const picture = (await canvas.screenshot()).toString('base64');
  return page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const size = 12;
    const copy = new OffscreenCanvas(size, size).getContext('2d')!;
    copy.drawImage(image, (image.width - size) / 2, (image.height - size) / 2, size, size, 0, 0, size, size);
    const { data: colours } = copy.getImageData(0, 0, size, size);
    let sum = 0;
    for (let i = 0; i < colours.length; i += 4) sum += colours[i] + colours[i + 1] + colours[i + 2];
    return sum / (3 * size * size);
  }, picture);
}

// #10717. A face that looks inwards is not drawn from outside, and one that is lit from
// behind is dark. Both show only in the picture.
test('turned and mirrored shapes are as bright from outside as a cylinder @engine-smoke', async ({ page, editor }) => {
  await editor.load();
  const send = (command: string, payload: Record<string, unknown>) =>
    page.evaluate(([name, data]) => { window.__FORGE_DISPATCH!(name, data); }, [command, payload] as const);
  const idOf = (name: string) => page.evaluate((wanted) =>
    Object.values((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes).find((node) => node.name === wanted)?.entityId, name);
  const remove = async (name: string) => {
    await send('delete_entities', { entityIds: [await idOf(name)] });
    await expect.poll(() => idOf(name), soon).toBeUndefined();
  };
  // Each shape stands alone in the middle, in front of the starting camera.
  await remove('Player');
  const bright = async (name: string) => {
    await expect.poll(() => idOf(name), soon).toBeDefined();
    await send('clear_selection', {});
    await page.evaluate(async () => {
      for (let i = 0; i < 5; i++) await new Promise((resolve) => { requestAnimationFrame(resolve); });
    });
    const value = await brightness(page);
    await remove(name);
    return value;
  };

  const empty = await brightness(page);
  await page.evaluate(() => { (window.__EDITOR_STORE as Store).getState().spawnEntity('cylinder', 'Cylinder', [0, 0.5, 0]); });
  const cylinder = await bright('Cylinder');
  expect(Math.abs(cylinder - empty), 'inert fixture: the cylinder is not in the middle').toBeGreaterThan(10);

  const wall: [number, number][] = [[0.5, 0], [0.5, 1], [0, 1.01]];
  for (const [name, profile] of [['Up', wall], ['Down', wall.toReversed()]] as const) {
    await page.evaluate(([title, points]) => {
      (window.__EDITOR_STORE as Store).getState().latheShape(points, { segments: 32, name: title });
    }, [name, profile] as const);
    expect(await bright(name) / cylinder, `turned, ${name}`).toBeGreaterThan(0.85);
  }

  const parts = await page.evaluate(() => {
    const { spawnEntity } = (window.__EDITOR_STORE as Store).getState();
    return [spawnEntity('cylinder', 'Mirrored', [0, 0.5, 0]), spawnEntity('cube', 'Far', [30, 0, 0])];
  });
  await expect.poll(() => idOf('Far'), soon).toBeDefined();
  await send('update_transform', { entityId: parts[0], scale: [-1, 1, 1] });
  await page.evaluate((ids) => { (window.__EDITOR_STORE as Store).getState().combineMeshes(ids as string[], true, 'Merged'); }, parts);
  expect(await bright('Merged') / cylinder, 'merged with a mirrored part').toBeGreaterThan(0.85);
});

// #10760. The cut runs on the thread that draws, a part of it in each frame. Only the real
// engine takes that long.
test('a detailed union says so on the screen, and the editor goes on meanwhile @engine-smoke', async ({ page, editor }, testInfo) => {
  await editor.load();
  await page.evaluate(() => {
    const { spawnEntity } = (window.__EDITOR_STORE as Store).getState();
    for (const [name, x] of [['Moon', 0], ['Sun', 0.5]] as const) {
      const entityId = spawnEntity('sphere', name, [x, x / 2, x / 4]);
      if (!entityId) throw new Error(`The engine did not spawn ${name}`);
    }
  });
  await expect.poll(() => parents(page), soon).toMatchObject({ Moon: null, Sun: null });
  // Large, because a cut of large balls takes longest.
  await page.evaluate(() => {
    for (const { name, entityId } of Object.values((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes)) {
      if (['Moon', 'Sun'].includes(name)) window.__FORGE_DISPATCH!('update_transform', { entityId, scale: [5, 5, 5] });
    }
  });
  await expect.poll(async () => (await saved(page)).Sun.transform, soon).toMatchObject({ scale: [5, 5, 5] });

  // Play before the work starts: the cut is refused, and its message goes.
  await page.evaluate(() => {
    const { sceneGraph, csgUnion, setCompletionMode } = (window.__EDITOR_STORE as Store).getState();
    setCompletionMode('sandbox');
    const id = (wanted: string) => Object.values(sceneGraph.nodes).find(({ name }) => name === wanted)!.entityId;
    csgUnion(id('Moon'), id('Sun'));
    const log = console.log;
    console.log = (...line: unknown[]) => {
      log(...line);
      if (!String(line[0]).startsWith('CSG started')) return;
      console.log = log;
      // Not from inside the engine's own report.
      setTimeout(() => { (window.__EDITOR_STORE as Store).getState().play(); });
    };
  });
  await expect(page.getByText('The game started first, so nothing was changed.', { exact: false })).toBeVisible(soon);
  await expect(page.getByText('Uniting "Moon" and "Sun"', { exact: false })).toHaveCount(0, soon);
  await page.evaluate(() => { (window.__EDITOR_STORE as Store).getState().stop(); });
  await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().engineMode), soon).toBe('edit');
  await expect.poll(() => parents(page), soon).toMatchObject({ Moon: null, Sun: null });
  expect(await parents(page)).not.toHaveProperty('Union Result');

  // Each frame notes whether the message can be read, and the end of the work is noted too.
  const seen = await page.evaluateHandle(() => {
    const notes = { frames: [] as { at: number; readable: boolean }[], done: 0 };
    const frame = () => {
      const toast = [...document.querySelectorAll('[data-sonner-toast]')].find((one) => one.textContent?.includes('Uniting "Moon" and "Sun"'));
      notes.frames.push({ at: performance.now(), readable: toast !== undefined && Number(getComputedStyle(toast).opacity) > 0.5 });
      if (!notes.done) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    const log = console.log;
    console.log = (...line: unknown[]) => {
      if (String(line[0]).startsWith('CSG union completed')) notes.done = performance.now();
      log(...line);
    };
    return notes;
  });
  await page.evaluate(() => {
    const { sceneGraph, csgUnion } = (window.__EDITOR_STORE as Store).getState();
    const id = (wanted: string) => Object.values(sceneGraph.nodes).find(({ name }) => name === wanted)!.entityId;
    csgUnion(id('Moon'), id('Sun'));
  });
  await expect.poll(() => seen.evaluate(({ done }) => done), { timeout: E2E_TIMEOUT_WASM_MS }).toBeGreaterThan(0);

  const { frames, done } = await seen.jsonValue();
  const during = frames.filter(({ at, readable }) => readable && at < done).map(({ at }) => at);
  const gaps = [...during, done].slice(1).map((at, i) => at - during[i]);
  const seconds = ((done - during[0]) / 1000).toFixed(1);
  const longest = Math.round(Math.max(...gaps));
  testInfo.annotations.push({ type: 'cut', description: `${seconds} s, at most ${longest} ms between two frames` });
  console.log(`The union of two large balls took ${seconds} s, with at most ${longest} ms between two frames`);
  // The work alone took 3.2 to 4.6 s here when it was done in one frame.
  expect(during.length, 'the message was not on the screen during the work').toBeGreaterThan(20);
  expect(longest, 'the tab did not answer during the work').toBeLessThan(1_500);
  await expect(page.getByText('Uniting "Moon" and "Sun"', { exact: false })).toHaveCount(0, soon);
  await expect.poll(() => parents(page), soon).toMatchObject({ 'Union Result': null });
});
