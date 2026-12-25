import type { Locator, Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_PIPELINE_LIVE_MS, E2E_TIMEOUT_WASM_MS } from '../constants';

type Store = typeof useEditorStore;

/**
 * Does what the cards of a tutorial say, and nothing else (#10729). A control is only ever found by
 * a name that stands in "quotes" on the card, every such name has to be used, and every card that
 * points somewhere has to have its place highlighted.
 */
class Reader {
  private names = new Set<string>();
  constructor(readonly page: Page) {}

  private bubble = () => this.page.getByTestId('tutorial-bubble');

  /** Read the card with this title, do what it asks, and check that nothing on it was left over. */
  async read(title: string, act: () => Promise<void> = async () => undefined, { points = true } = {}) {
    await expect(this.bubble().getByRole('heading', { name: title }), `the card "${title}"`).toBeVisible();
    const text = await this.bubble().locator('p[id]').first().innerText();
    this.names = new Set([...text.matchAll(/"([^"]+)"/g)].map(([, name]) => name));
    if (points) await expect(this.page.getByTestId('tutorial-highlight')).toBeInViewport();
    await act();
    expect([...this.names], `names on "${title}" that nobody needed`).toEqual([]);
  }

  /** The control that the card calls by this name. */
  named(name: string, find: (page: Page) => Locator): Locator {
    expect([...this.names], 'the card names it').toContain(name);
    this.names.delete(name);
    return find(this.page);
  }
  button = (name: string) => this.named(name, (page) => page.getByRole('button', { name, exact: true }).first());
  choice = (name: string) => this.named(name, (page) => page.getByRole('menuitem', { name, exact: true }));
  field = (name: string) => this.named(name, (page) => page.getByLabel(name).first());
  section = (name: string) => this.named(name, (page) => page.getByRole('heading', { name }).first());

  /** What the card asks to type, up to the end of that sentence. */
  async wantedText(): Promise<string> {
    const text = await this.bubble().locator('p[id]').first().innerText();
    return /type: ([^.]+)\./i.exec(text)![1];
  }
  next = async (name = 'Next') => this.bubble().getByRole('button', { name, exact: true }).click();

  /** A point of the scene, from its middle. */
  private async scenePoint(dx: number, dy: number): Promise<[number, number]> {
    const box = (await this.page.locator('#game-canvas').boundingBox())!;
    return [box.x + box.width / 2 + dx, box.y + box.height / 2 + dy];
  }
  async clickScene(dx = 0, dy = 0) {
    await this.page.mouse.click(...await this.scenePoint(dx, dy));
  }
  /** The green arrow starts at the selected object and points up. */
  async dragGreenArrowUp() {
    const [x, y] = await this.scenePoint(0, -50);
    await this.page.mouse.move(x, y, { steps: 4 });
    await this.page.waitForTimeout(300);
    await this.page.mouse.down();
    await this.page.mouse.move(x, y - 90, { steps: 12 });
    await this.page.waitForTimeout(300);
    await this.page.mouse.up();
  }
}

const layouts = [
  { name: 'dock', compact: false, viewport: { width: 1280, height: 720 } },
  { name: 'compact', compact: true, viewport: { width: 420, height: 800 } },
];

for (const { name, compact, viewport } of layouts) {
  test(`the tutorials can be followed word for word in the ${name} layout @engine-smoke`, async ({ page, editor }) => {
    // About 25 cards, each with the engine in between; measured at under four minutes with software rendering.
    test.setTimeout(2 * E2E_TIMEOUT_PIPELINE_LIVE_MS);
    const reader = new Reader(page);
    const state = <T>(read: string) => page.evaluate<T>(`window.__EDITOR_STORE.getState().${read}`);
    // The question about cookies stands in front of the toolbar of a small window until it is answered.
    await page.addInitScript(() => localStorage.setItem('forge-cookie-consent', 'false'));
    await page.setViewportSize(viewport);
    await editor.load();
    /** An empty scene without a goal, as in a new project. */
    const empty = async () => {
      // The engine takes no scene before its first frame.
      await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().newScene())).toBe(true);
      await expect.poll(() => page.evaluate(() => {
        const { sceneGraph, setCompletionMode } = (window.__EDITOR_STORE as Store).getState();
        return !Object.values(sceneGraph.nodes).some(({ name }) => /cube|player/i.test(name)) && setCompletionMode('sandbox').ok;
      })).toBe(true);
    };
    const openInspector = async () => {
      if (!compact) return;
      await reader.button('Inspector').click();
    };
    const closeDrawer = async () => { if (compact) await reader.button('Close panel').click(); };
    const add = async (what: string) => {
      await reader.button('Add Entity').click();
      await reader.choice(what).click();
    };
    const playAndStop = async (title: string, drawerOpen = true) => {
      await reader.read(title, async () => {
        if (drawerOpen) await closeDrawer();
        await reader.button('Play').click();
      });
      await reader.read('Back to Editing', () => reader.button('Stop').click());
    };

    await empty();
    await page.getByRole('button', { name: 'Help menu' }).click();
    await page.getByRole('menuitem', { name: 'Tutorial: Your First Scene' }).click();
    await reader.read('Welcome to SpawnForge', () => reader.next(), { points: false });
    await reader.read('Add a Cube', () => add('Cube'));
    await reader.read('Select It', () => reader.clickScene());
    await reader.read('Move It', async () => {
      await reader.dragGreenArrowUp();
      await reader.next();
    });
    expect((await state<number[]>('primaryTransform.position'))[1], 'the green arrow lifts').toBeGreaterThan(0.6);
    await reader.read('Add Some Color', async () => {
      await openInspector();
      await expect(reader.section('Material')).toBeVisible();
      await reader.field('Color').fill('#ff3300');
      await reader.next();
    });
    await reader.read('Let There Be Light', async () => {
      await closeDrawer();
      await add('Directional Light');
    });
    await playAndStop('See Your Creation', false);
    await reader.read('You Did It!', () => reader.next('Next: Make It Move'), { points: false });

    await reader.read("Let's Add Movement", () => reader.next(), { points: false });
    await reader.read('Select Your Cube', async () => {
      // There is a cube already, and it may be selected still.
      reader.button('Add Entity');
      reader.named('Cube', () => page.locator('#game-canvas'));
      if (await state('primaryId') === null) await reader.clickScene(0, -60);
      else await reader.next();
    });
    await reader.read('Give It a Script', async () => {
      await openInspector();
      await expect(reader.section('Script')).toBeVisible();
      await reader.button('Add Script').click();
    });
    await reader.read('Use a Finished Script', async () => {
      reader.named('Template...', () => page.getByTestId('script-template'));
      await reader.named('Rotating Object', () => page.getByTestId('script-template')).selectOption({ label: 'Rotating Object' }, { timeout: E2E_TIMEOUT_WASM_MS });
    });
    await playAndStop('Watch It Turn');
    await reader.read('Great Work!', () => reader.next('Next: Physics Playground'), { points: false });

    await empty();
    await reader.read('Drop a Ball', () => reader.next(), { points: false });
    await reader.read('Create a Ground', () => add('Plane'));
    await reader.read('Select the Ground', () => reader.clickScene(0, 10));
    await reader.read('Make It Solid', async () => {
      await openInspector();
      // The drawer still shows the script of the tutorial before.
      if (compact) await page.getByRole('tab').first().click();
      await expect(reader.section('Physics')).toBeVisible();
      await reader.field('Enabled').check();
      reader.named('Fixed', () => page.locator('body'));
      await reader.field('Body Type').selectOption({ label: 'Fixed' });
    });
    await reader.read('Add a Ball', async () => {
      await closeDrawer();
      await add('Sphere');
    });
    await reader.read('Select the Ball', () => reader.clickScene());
    await reader.read('Lift It Up', async () => {
      await reader.dragGreenArrowUp();
      await reader.next();
    });
    await reader.read('Let It Fall', async () => {
      await openInspector();
      await expect(reader.section('Physics')).toBeVisible();
      await reader.field('Enabled').check();
      reader.named('Dynamic', () => page.locator('body'));
      await expect(reader.field('Body Type')).toHaveValue('dynamic');
    });
    await playAndStop('Watch Gravity');
    await reader.read('Experiment', () => reader.next('Complete'), { points: false });
    await expect(page.getByTestId('tutorial-bubble')).toHaveCount(0);
  });
}

// The assistant's answers are not what the tutorial is about, and a real one costs money.
test('the AI tutorial can be followed word for word in both layouts [substituted: AI provider] @engine-smoke', {
  annotation: { type: 'substitution', description: 'AI provider' },
}, async ({ page, editor }) => {
  test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS);
  const asked: string[] = [];
  await page.route('**/api/chat', async (route) => {
    asked.push(route.request().postData() ?? '');
    await route.fulfill({
      contentType: 'text/event-stream',
      body: 'data: {"type":"text-delta","id":"1","delta":"Done."}\n\ndata: {"type":"finish"}\n\n',
    });
  });
  await page.addInitScript(() => localStorage.setItem('forge-cookie-consent', 'false'));
  await editor.load();
  await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().setCompletionMode('sandbox').ok)).toBe(true);
  const reader = new Reader(page);

  for (const { compact, viewport } of layouts) {
    await page.setViewportSize(viewport);
    const before = asked.length;
    const composer = page.locator(compact ? '#tabpanel-chat' : '[data-testid="chat-overlay"]').getByPlaceholder(/Describe what you want/);
    const send = async () => {
      const text = await reader.wantedText();
      await composer.fill(text);
      await page.keyboard.press('Enter');
      await expect.poll(() => asked.at(-1)).toContain(text);
      await reader.next();
    };
    await page.getByRole('button', { name: 'Help menu' }).click();
    await page.getByRole('menuitem', { name: 'Tutorial: Build with AI' }).click();
    await reader.read('AI-Powered Building', () => reader.next(), { points: false });
    await reader.read('Open the AI Chat', async () => {
      if (compact) {
        await reader.button('Inspector').click();
        await reader.named('AI Chat', () => page.locator('#tab-chat')).click();
      } else {
        await page.keyboard.press('Control+k');
        await expect(reader.named('AI Chat', () => page.getByTestId('chat-overlay'))).toBeVisible();
      }
    }, { points: compact });
    await reader.read('Your First Message', send);
    await reader.read('Add Some Life', send);
    expect(asked.length).toBe(before + 2);
    await reader.read('See It in Action', async () => {
      if (compact) await reader.button('Close panel').click();
      else await page.keyboard.press('Control+k');
      await reader.button('Play').click();
    });
    await reader.read('Back to Editing', () => reader.button('Stop').click());
    await reader.read('Explore Further', () => reader.next('Complete'), { points: false });
  }
});
