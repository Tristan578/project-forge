import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/editor.fixture';
import {
  E2E_TIMEOUT_ELEMENT_MS,
  E2E_TIMEOUT_ENGINE_FULL_MS,
  E2E_TIMEOUT_INTERACTION_MS,
  E2E_TIMEOUT_PIPELINE_LIVE_MS,
  E2E_TIMEOUT_TEST_MS,
} from '../constants';
import foxBerries from '../fixtures/gdd/fox-berries-2d.json';
import { collectEngineConsole, expectNoEngineRejections } from '../helpers/engine-console';

/**
 * "A platformer where a fox collects berries", from the plan to the win (#10464).
 *
 * The language model's answer is a fixture; everything after it is real: the
 * plan builder, the executors, the WASM engine, the Play button and the keys.
 * The first test starts where a person does, on the dashboard (#10745).
 * The player in this test knows what a person knows from looking at the
 * screen, which is where the fox, the platforms and the berries are. It walks
 * and jumps with the arrow keys and the space bar until the engine says the
 * game is won.
 */

type Vec3 = [number, number, number];

interface EditorState {
  orchestratorStatus: string;
  orchestratorError: string | null;
  pendingGate: { id: string } | null;
  currentPlan: {
    steps: Array<{ executor: string; status: string; error?: { code: string; message: string } }>;
  } | null;
  engineMode: string;
  gameWon: boolean;
  projectType: string;
  camera2dData: { zoom: number } | null;
  physics2dEnabled: Record<string, boolean>;
  sceneGraph: { nodes: Record<string, { name?: string }> };
  startDecomposition: (prompt: string, projectType: string) => Promise<void>;
  runPipelineFromPlan: () => Promise<void>;
  resolveGate: (decision: 'approved' | 'rejected') => void;
  loadScene: (json: string) => boolean;
  isEngineAttached: () => boolean;
}

interface EditorWindow {
  __EDITOR_STORE: { getState: () => EditorState };
  __FORGE_DISPATCH: (command: string, payload: Record<string, unknown>) => boolean;
  __FORGE_READ_ENTITY_OBSERVATION?: (
    id: string,
  ) => { transform?: { position: Vec3; scale: Vec3 } } | undefined;
}

const MAX_GATES = 3;
/** `SCENE_EXPORTED_EVENT` in src/lib/engine/sceneExportWire.ts. */
const SCENE_EXPORTED_EVENT = 'forge:scene-exported';

/**
 * A software renderer draws a few frames a second, and the 2D simulation moves
 * on by at most a sixtieth of a second for each. A leg that takes a player one
 * second can take this test ten. Eight of them fit into the limit of a test.
 */
const LEG_TIMEOUT_MS = 35_000;

/** The same fox and berries, seen from above. */
const topDown = {
  ...foxBerries,
  id: 'gdd-fox-berries-top-down',
  description: 'a top-down game where a fox collects berries',
  systems: foxBerries.systems.map(system => {
    if (system.category === 'movement' || system.category === 'camera') return { ...system, type: 'top-down' };
    return system.category === 'world' ? { ...system, type: 'forest', config: {} } : system;
  }),
};

async function buildGame(page: Page, gdd: unknown = foxBerries): Promise<void> {
  await page.route('**/api/game/decompose', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ gdd }) }),
  );
  await page.route('**/api/game/pipeline', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ reservationId: 'e2e-res' }) }),
  );
  await page.evaluate(async () => {
    const store = (window as unknown as EditorWindow).__EDITOR_STORE;
    await store.getState().startDecomposition('a platformer where a fox collects berries', '2d');
    // Not awaited: it only settles once every gate below is approved.
    void store.getState().runPipelineFromPlan();
  });
  await approveUntilBuilt(page, () => page.evaluate(() => {
    (window as unknown as EditorWindow).__EDITOR_STORE.getState().resolveGate('approved');
  }));
}

/** Answer every gate with `approve` until the build is over, and expect that it succeeded. */
async function approveUntilBuilt(page: Page, approve: () => Promise<void>): Promise<void> {
  for (let gate = 0; gate <= MAX_GATES; gate += 1) {
    const handle = await page.waitForFunction(
      () => {
        const state = (window as unknown as EditorWindow).__EDITOR_STORE.getState();
        if (state.pendingGate) return 'gate';
        return ['completed', 'failed', 'cancelled'].includes(state.orchestratorStatus)
          ? state.orchestratorStatus
          : null;
      },
      undefined,
      { timeout: E2E_TIMEOUT_TEST_MS },
    );
    const status = await handle.jsonValue();
    if (status !== 'gate') {
      const outcome = await page.evaluate(() => {
        const { orchestratorError, currentPlan } = (window as unknown as EditorWindow).__EDITOR_STORE.getState();
        return { orchestratorError, failed: currentPlan?.steps.filter(s => s.status === 'failed') };
      });
      expect(status, JSON.stringify(outcome)).toBe('completed');
      return;
    }
    const answered = await page.evaluate(() => (window as unknown as EditorWindow).__EDITOR_STORE.getState().pendingGate?.id);
    await approve();
    // Until the answer is taken, the same gate would be seen again.
    await page.waitForFunction(
      id => (window as unknown as EditorWindow).__EDITOR_STORE.getState().pendingGate?.id !== id,
      answered,
      { timeout: E2E_TIMEOUT_INTERACTION_MS },
    );
  }
  throw new Error(`more than ${MAX_GATES} approval gates`);
}

const PROJECT_ID = 'e2e-fox';

/** The way of a person: describe the game on the dashboard, read the plan, press "Build it". */
async function describeAndBuildGame(page: Page): Promise<void> {
  let project: unknown = null;
  await page.addInitScript(() => {
    localStorage.setItem('forge:preferred-backend', 'webgl2');
    localStorage.setItem('forge-mobile-dismissed', '1');
    localStorage.setItem('forge-checklist-dismissed', '1');
    localStorage.setItem('forge-cookie-consent', 'false');
  });
  await page.route('**/api/projects', route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: [] });
    project = route.request().postDataJSON();
    return route.fulfill({ status: 201, json: { id: PROJECT_ID } });
  });
  await page.route(`**/api/projects/${PROJECT_ID}`, route =>
    route.fulfill({ json: route.request().method() === 'PUT' ? { success: true } : project }),
  );
  await page.route('**/api/user/profile', route => route.fulfill({ json: {
    displayName: 'E2E', email: 'e2e@example.com', tier: 'starter', createdAt: '2026-12-01T00:00:00.000Z',
    activeFeatures: null, spendableTokens: 5000,
  } }));
  await page.route('**/api/tokens/balance', route => route.fulfill({ json: {
    monthlyRemaining: 5000, monthlyTotal: 5000, addon: 0, total: 5000, nextRefillDate: null,
  } }));
  const asked: unknown[] = [];
  await page.route('**/api/game/decompose', route => {
    asked.push(route.request().postDataJSON());
    return route.fulfill({ json: { gdd: foxBerries } });
  });
  await page.route('**/api/game/pipeline', route => route.fulfill({ json: { reservationId: 'e2e-res' } }));

  await page.goto('/dev/dashboard', { waitUntil: 'commit', timeout: E2E_TIMEOUT_TEST_MS });
  await page.getByTestId('empty-state-ai-cta').click();
  const dialog = page.getByRole('dialog', { name: 'New Project' });
  await dialog.getByRole('textbox', { name: 'What is your game about?' }).fill('a platformer where a fox collects berries');
  await expect(dialog.getByRole('radio', { name: 'Flat (2D)' })).toBeChecked();
  await page.keyboard.press('Control+Enter');

  const build = page.getByRole('button', { name: 'Build it' });
  // Includes the start of the engine.
  await expect(build).toBeEnabled({ timeout: E2E_TIMEOUT_ENGINE_FULL_MS });
  await expect(page.getByText('This will be a flat (2D) game.').first()).toBeVisible();
  expect(asked).toEqual([expect.objectContaining({ projectType: '2d' })]);
  await page.waitForFunction(
    () => (window as unknown as EditorWindow).__EDITOR_STORE.getState().isEngineAttached(),
    undefined,
    { timeout: E2E_TIMEOUT_ENGINE_FULL_MS },
  );
  await build.click();
  await approveUntilBuilt(page, () => page.getByRole('button', { name: 'Approve' }).click());
}

interface Thing { id: string; name: string; position: Vec3; scale: Vec3 }

/** Where everything in the scene is, as the engine reports it. */
async function look(page: Page): Promise<Thing[]> {
  const handle = await page.waitForFunction(
    () => {
      const editor = window as unknown as EditorWindow;
      const state = editor.__EDITOR_STORE.getState();
      const things = [];
      for (const [id, node] of Object.entries(state.sceneGraph.nodes)) {
        if (node.name === 'Main Camera') continue;
        editor.__FORGE_DISPATCH('get_entity_details', { entityId: id });
        const transform = editor.__FORGE_READ_ENTITY_OBSERVATION?.(id)?.transform;
        if (!transform) return null;
        things.push({ id, name: node.name ?? '', position: transform.position, scale: transform.scale });
      }
      return things;
    },
    undefined,
    { timeout: E2E_TIMEOUT_ELEMENT_MS },
  );
  return (await handle.jsonValue()) as Thing[];
}

/** One leg of the way: walk to `x`, or jump from where the player stands to land around `x`. */
type Leg = { walkTo: number } | { walkUpTo: number } | { jumpTo: number; landingTop: number };

/**
 * Play the legs with real key events on the game's canvas, reading the fox's
 * position from the engine. Resolves with what happened on each leg.
 */
function play(page: Page, foxId: string, legs: Leg[]): Promise<{ log: string[]; won: boolean }> {
  return page.evaluate(
    async ({ foxId, legs, legMs }) => {
      const editor = window as unknown as EditorWindow;
      const canvas = document.querySelector<HTMLCanvasElement>('canvas#game-canvas');
      if (!canvas) throw new Error('no game canvas');
      const held = new Set<string>();
      const key = (type: 'keydown' | 'keyup', code: string) => {
        canvas.dispatchEvent(new KeyboardEvent(type, { code, key: code === 'Space' ? ' ' : code, bubbles: true }));
      };
      const hold = (codes: string[]) => {
        for (const code of [...held]) if (!codes.includes(code)) { held.delete(code); key('keyup', code); }
        for (const code of codes) if (!held.has(code)) { held.add(code); key('keydown', code); }
      };
      const frame = () => new Promise<void>(resolve => { requestAnimationFrame(() => resolve()); });
      const won = () => editor.__EDITOR_STORE.getState().gameWon;
      const fox = (): [number, number] => {
        editor.__FORGE_DISPATCH('get_entity_details', { entityId: foxId });
        const position = editor.__FORGE_READ_ENTITY_OBSERVATION?.(foxId)?.transform?.position;
        if (!position) throw new Error('the engine does not report the fox');
        return [position[0], position[1]];
      };
      const until = async (what: string, done: () => boolean, ms: number) => {
        const end = performance.now() + ms;
        while (!done() && !won()) {
          if (performance.now() > end) throw new Error(`${what}: the fox is at ${fox().map(n => n.toFixed(2)).join(', ')}`);
          await frame();
        }
      };
      const log: string[] = [];
      for (const leg of legs) {
        if (won()) break;
        const [startX, startY] = fox();
        if ('walkUpTo' in leg) {
          const up = leg.walkUpTo > startY ? 1 : -1;
          hold([up > 0 ? 'ArrowUp' : 'ArrowDown']);
          await until(`walking up or down to ${leg.walkUpTo}`, () => (fox()[1] - leg.walkUpTo) * up >= 0, legMs);
          hold([]);
          log.push(`${JSON.stringify(leg)} -> ${fox().map(n => n.toFixed(2)).join(', ')}`);
          continue;
        }
        const target = 'walkTo' in leg ? leg.walkTo : leg.jumpTo;
        const direction = target > startX ? 1 : -1;
        const arrow = direction > 0 ? 'ArrowRight' : 'ArrowLeft';
        const arrived = () => (fox()[0] - target) * direction >= 0;
        if ('walkTo' in leg) {
          hold([arrow]);
          await until(`walking to ${target}`, arrived, legMs);
        } else {
          hold([arrow, 'Space']);
          await until(`leaving the ground for ${target}`, () => fox()[1] > startY + 0.2, legMs);
          hold([arrow]);
          await until(`jumping to ${target}`, arrived, legMs);
          hold([]);
          const standing = leg.landingTop + 0.5;
          // At rest there, and not on the way up past it.
          let [last, still] = [Infinity, 0];
          await until(`landing on ${leg.landingTop}`, () => {
            const height = fox()[1];
            still = Math.abs(height - last) < 0.005 && Math.abs(height - standing) < 0.1 ? still + 1 : 0;
            last = height;
            return still >= 3;
          }, legMs);
        }
        hold([]);
        log.push(`${JSON.stringify(leg)} -> ${fox().map(n => n.toFixed(2)).join(', ')}`);
      }
      hold([]);
      await until('waiting for the win', won, 5000).catch(() => {});
      return { log, won: won() };
    },
    { foxId, legs, legMs: LEG_TIMEOUT_MS },
  );
}

/** How many pixels of a screenshot are close to a colour. */
async function countColour(page: Page, png: Buffer, rgb: Vec3): Promise<number> {
  return page.evaluate(
    async ({ data, rgb }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('no 2D context');
      context.drawImage(image, 0, 0);
      const { data: pixels } = context.getImageData(0, 0, image.width, image.height);
      let count = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (rgb.every((channel, c) => Math.abs((pixels[i + c] ?? 0) - channel) < 24)) count += 1;
      }
      return count;
    },
    { data: png.toString('base64'), rgb },
  );
}

/** Wait until the engine plays and the fox is on screen. */
async function seeTheFoxInPlay(page: Page): Promise<void> {
  await page.waitForFunction(
    () => (window as unknown as EditorWindow).__EDITOR_STORE.getState().engineMode === 'play',
    undefined,
    { timeout: E2E_TIMEOUT_INTERACTION_MS },
  );

  // The fox starts at the far left of the level, out of the editor's view, so
  // seeing its orange proves both the sprite and the camera that follows it.
  const canvas = page.locator('canvas#game-canvas');
  await expect
    .poll(async () => countColour(page, await canvas.screenshot(), [232, 121, 43]), {
      // The "First playtest!" card covers the middle of the canvas for a moment.
      timeout: E2E_TIMEOUT_INTERACTION_MS + 20_000,
      message: 'the fox is not on screen',
    })
    .toBeGreaterThan(200);
}

test.describe('A generated 2D platformer @engine @engine-smoke', () => {
  test.describe.configure({ timeout: 2 * E2E_TIMEOUT_PIPELINE_LIVE_MS });

  test('is described on the dashboard, built, played, and won by collecting every berry [substituted: project server]', {
    annotation: { type: 'substitution', description: 'project server' },
  }, async ({ page }, testInfo) => {
    const engineConsole = collectEngineConsole(page);
    await describeAndBuildGame(page);
    expectNoEngineRejections(engineConsole);

    const things = await look(page);
    const one = (name: string): Thing => {
      const thing = things.find(t => t.name === name);
      if (!thing) throw new Error(`${name} is not in the scene: ${things.map(t => t.name).join(', ')}`);
      return thing;
    };
    const fox = one('Fox');
    const berries = things.filter(t => t.name.startsWith('Berry'));
    expect(berries).toHaveLength(4);
    const state = await page.evaluate(id => {
      const s = (window as unknown as EditorWindow).__EDITOR_STORE.getState();
      return { projectType: s.projectType, zoom: s.camera2dData?.zoom, body: s.physics2dEnabled[id] };
    }, fox.id);
    expect(state).toEqual({ projectType: '2d', zoom: 48, body: true });

    // The "First …!" cards lie over this button, for five seconds each (#10811).
    await page.getByTestId('quick-start-play-now').click({ timeout: E2E_TIMEOUT_INTERACTION_MS + 20_000 });
    await seeTheFoxInPlay(page);
    const canvas = page.locator('canvas#game-canvas');
    await testInfo.attach('play', { body: await canvas.screenshot(), contentType: 'image/png' });

    // Up the three platforms, then back down to the berry on the floor.
    const shelves = ['Platform 1', 'Platform 2', 'Platform 3'].map(name => {
      const { position: [x, y], scale: [width, height] } = one(name);
      return { x, left: x - width / 2, right: x + width / 2, top: y + height / 2 };
    });
    const [first, second, third] = shelves;
    const floorBerry = berries.reduce((low, berry) => (berry.position[1] < low.position[1] ? berry : low));
    const legs: Leg[] = [
      { walkTo: first.left - 1.6 },
      { jumpTo: first.left + 1, landingTop: first.top },
      { walkTo: first.right - 0.4 },
      { jumpTo: second.left + 0.8, landingTop: second.top },
      { walkTo: second.right - 0.4 },
      { jumpTo: third.left + 0.8, landingTop: third.top },
      // Past the berry and off the far end: going back left lands on Platform 2.
      { walkTo: third.right + 1 },
      { walkTo: floorBerry.position[0] - 0.5 },
    ];
    const result = await play(page, fox.id, legs);
    await testInfo.attach('way', { body: result.log.join('\n'), contentType: 'text/plain' });
    expect(result.won, result.log.join('\n')).toBe(true);
    expectNoEngineRejections(engineConsole);
  });

  test('seen from above, is walked in every direction and won the same way', async ({ page, editor }) => {
    const engineConsole = collectEngineConsole(page);
    await editor.load();
    await buildGame(page, topDown);
    const things = await look(page);
    const fox = things.find(({ name }) => name === 'Fox');
    if (!fox) throw new Error('no fox');
    await page.locator('button[aria-label="Play"]').click();
    await seeTheFoxInPlay(page);
    const legs = things
      .filter(({ name }) => name.startsWith('Berry'))
      .flatMap(({ position: [x, y] }): Leg[] => [{ walkTo: x }, { walkUpTo: y }]);
    expect(legs).toHaveLength(8);
    const result = await play(page, fox.id, legs);
    expect(result.won, result.log.join('\n')).toBe(true);
    expectNoEngineRejections(engineConsole);
  });

  test('keeps its look and its view when it is saved and opened again', async ({ page, editor }) => {
    await editor.load();
    await buildGame(page);
    const saved = await page.evaluate(
      eventName =>
        new Promise<string>(resolve => {
          window.addEventListener(eventName, event => {
            resolve((event as CustomEvent<{ json: string }>).detail.json);
          }, { once: true });
          (window as unknown as EditorWindow).__FORGE_DISPATCH('export_scene', {});
        }),
      SCENE_EXPORTED_EVENT,
    );
    expect(JSON.parse(saved)).toMatchObject({ metadata: { projectType: '2d' }, camera2d: { zoom: 48 } });

    // A new page is a new engine, which starts in 3D at its own zoom.
    await editor.load();
    await page.evaluate(json => {
      (window as unknown as EditorWindow).__EDITOR_STORE.getState().loadScene(json);
    }, saved);
    await expect
      .poll(
        () => page.evaluate(() => {
          const state = (window as unknown as EditorWindow).__EDITOR_STORE.getState();
          return { projectType: state.projectType, zoom: state.camera2dData?.zoom };
        }),
        { timeout: E2E_TIMEOUT_INTERACTION_MS },
      )
      .toEqual({ projectType: '2d', zoom: 48 });
    // A person can see which picture the fox has, and choose another one.
    await page.getByText('Fox', { exact: true }).first().click();
    await expect(page.getByLabel('Built-in picture')).toHaveValue('builtin:fox', { timeout: E2E_TIMEOUT_INTERACTION_MS });
    // Asked of the engine, not of the Play button: the button refuses every
    // reopened game until #10668 is fixed, 3D ones too.
    await page.evaluate(() => (window as unknown as EditorWindow).__FORGE_DISPATCH('play', {}));
    await seeTheFoxInPlay(page);
  });
});
