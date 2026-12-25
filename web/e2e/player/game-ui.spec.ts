/**
 * Menus and HUDs in three real browser engines: sizes, touch, keys, and what a stranger's
 * screens can reach. The page has the policy of the player, and nothing else of it.
 */
import path from 'node:path';
import { expect, test as base, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { buildContentSecurityPolicy } from '../../src/lib/security/csp';
import type { GameUi } from './gameUiEntry';

declare global {
  interface Window { gameUi: GameUi; running: ReturnType<GameUi['play']> }
}

const PAGE = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Game</title><link rel="stylesheet" href="page.css">
<canvas tabindex="0"></canvas><div id="ui"></div><script src="page.js"></script>`;
const STYLE = 'html,body{margin:0;height:100%;overflow:hidden}canvas,#ui{position:absolute;left:0;top:0;width:100%;height:100%}#ui{pointer-events:none;overflow:hidden;font-family:sans-serif}';
const POLICY = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:";

let script = '';
base.beforeAll(async () => {
  const { outputFiles } = await build({
    entryPoints: [path.join(__dirname, 'gameUiEntry.ts')], tsconfig: path.join(__dirname, '../../tsconfig.json'),
    bundle: true, format: 'iife', platform: 'browser', target: 'es2022', write: false, logLevel: 'silent',
  });
  script = outputFiles[0].text;
});

/** Every request that the page makes, but for its own three files. */
const test = base.extend<{ requests: string[]; policy: string }>({
  policy: [POLICY, { option: true }],
  requests: [async ({ page, policy }, use) => {
    const requests: string[] = [];
    await page.route('**/*', async (route) => {
      const { pathname, host } = new URL(route.request().url());
      if (host === 'game.test' && pathname === '/') return route.fulfill({ contentType: 'text/html', body: PAGE, headers: { 'content-security-policy': policy } });
      if (host === 'game.test' && pathname === '/page.css') return route.fulfill({ contentType: 'text/css', body: STYLE });
      if (host === 'game.test' && pathname === '/page.js') return route.fulfill({ contentType: 'text/javascript', body: script });
      if (pathname !== '/favicon.ico') requests.push(route.request().url());
      return route.abort();
    });
    await page.goto('http://game.test/');
    await use(requests);
  }, { auto: true }],
});

const state = (page: Page, key: string) => page.evaluate((name) => window.running.session.ui()!.state.get(name), key);
/** A menu reacts a moment after it opens. */
const settle = (page: Page) => page.waitForTimeout(350);

for (const [width, height] of [[360, 640], [640, 360], [1440, 900]] as const) {
  for (const preset of ['main_menu', 'hud', 'pause_menu', 'victory', 'game_over', 'inventory', 'dialog'] as const) {
    test(`the preset ${preset} can be read and tapped at ${width} by ${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const seen = await page.evaluate(async (kind) => {
        window.running = window.gameUi.play([{ ...window.gameUi.preset(kind), visible: true }]);
        window.running.session.write('score', 1234);
        window.running.session.write('health', 50);
        // Frames and not a time: a busy machine draws fewer.
        for (let count = 0; count < 5; count += 1) await new Promise(requestAnimationFrame);
        const texts = document.createTreeWalker(document.getElementById('ui')!, NodeFilter.SHOW_TEXT);
        const sizes: [string, number][] = [];
        const outside: string[] = [];
        while (texts.nextNode()) {
          const text = texts.currentNode as Text;
          if (text.data.trim() === '') continue;
          sizes.push([text.data, parseFloat(getComputedStyle(text.parentElement!).fontSize)]);
          const range = document.createRange();
          range.selectNodeContents(text);
          const { left, right, top, bottom } = range.getBoundingClientRect();
          if (left < -1 || top < -1 || right > innerWidth + 1 || bottom > innerHeight + 1) outside.push(text.data);
          const button = text.parentElement!.closest('button')?.getBoundingClientRect();
          if (button && (left < button.left - 1 || right > button.right + 1 || top < button.top - 1 || bottom > button.bottom + 1)) outside.push(`${text.data} in its button`);
        }
        const buttons = [...document.querySelectorAll('button')].map((button) => {
          const { left, top, width: w, height: h } = button.getBoundingClientRect();
          const [x, y] = [left + w / 2, top + h / 2];
          // The corners of a square of 44 pixels around the middle, or as near to it as the screen goes.
          const corners = [[-21, -21], [21, -21], [-21, 21], [21, 21]].map(([dx, dy]) =>
            document.elementFromPoint(Math.max(1, Math.min(innerWidth - 1, x + dx)), Math.max(1, Math.min(innerHeight - 1, y + dy)))?.closest('button') === button);
          return { name: button.ariaLabel, inside: left >= 0 && top >= 0 && left + w <= innerWidth && top + h <= innerHeight, corners };
        });
        return { sizes, outside, buttons, problems: window.gameUi.problems };
      }, preset);
      expect(seen.outside).toEqual([]);
      expect(seen.problems).toEqual([]);
      expect(seen.sizes.length).toBeGreaterThan(1);
      for (const [text, size] of seen.sizes) expect(size, text).toBeGreaterThanOrEqual(12);
      for (const button of seen.buttons) expect(button).toEqual({ name: button.name, inside: true, corners: [true, true, true, true] });
    });
  }
}

test('text gets smaller to fit, but not below 12 pixels or its own size, and does not jump with a score', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const sizes = await page.evaluate(async () => {
    const { createWidget, play, screen } = window.gameUi;
    const text = (name: string, content: string, fontSize: number, width = 50) =>
      createWidget('text', { name, x: 0, y: 0, width, height: 5, config: { content }, style: { fontSize } });
    window.running = play([screen('S', { visible: true, widgets: [
      text('normal', 'Hello', 16), text('small', 'Tiny', 10), text('long', 'Extraordinarily', 60, 40), text('score', 'Score {{score}}', 40, 40),
    ] })]);
    // Frames and not a time: a busy machine draws fewer.
    const frame = async () => { for (let count = 0; count < 5; count += 1) await new Promise(requestAnimationFrame); };
    const size = (index: number) => parseFloat(getComputedStyle(document.querySelectorAll<HTMLElement>('#ui > div > div > div > div > div')[index]).fontSize);
    const scores: number[] = [];
    for (const score of [9, 10, 9, 10, 99999999, 9, 10]) {
      window.running.session.write('score', score);
      await frame();
      scores.push(size(3));
    }
    return { normal: size(0), small: size(1), long: size(2), scores };
  });
  expect([sizes.normal, sizes.small]).toEqual([12, 10]);
  expect(sizes.long).toBeGreaterThanOrEqual(12);
  expect(sizes.long).toBeLessThan(36);
  const [nine, ...rest] = sizes.scores;
  expect(rest.slice(0, 3)).toEqual([nine, nine, nine]);
  expect(rest[3]).toBeLessThan(nine);
  expect(rest.slice(4)).toEqual([rest[3], rest[3]]);
});

test('a button wider than the phone is all there, also beside a notch', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.evaluate(() => {
    const { createWidget, play, screen } = window.gameUi;
    const button = createWidget('button', {
      name: 'wide', x: 50, y: 98, width: 20, height: 6, anchor: 'top_center', config: { label: 'Wide', action: { type: 'set_state', key: 'pressed', value: true } },
      constraints: { offsetX: 0, offsetY: 0, minWidth: 400, maxWidth: null, minHeight: 60, maxHeight: null },
    });
    window.running = play([screen('S', { visible: true, widgets: [button] })]);
    window.running.renderer.setInsets({ top: 0, right: 0, bottom: 34, left: 20 });
  });
  const button = page.getByRole('button', { name: 'Wide' });
  await expect.poll(() => button.boundingBox()).toEqual({ x: 20, y: 546, width: 340, height: 60 });
  await button.click({ position: { x: 335, y: 30 } });
  expect(await state(page, 'pressed')).toBe(true);
});

/** A HUD with a button, a slider and a switch, and a menu that the button opens. */
const start = (page: Page) => page.evaluate(() => {
  const { createWidget, play, screen } = window.gameUi;
  const bound = (stateKey: string) => ({ valueBinding: { stateKey, direction: 'read_write', transform: null } });
  const button = (label: string, y: number, action: object) => createWidget('button', { name: label, x: 10, y, width: 30, height: 10, config: { label, action } });
  window.running = play([
    screen('HUD', { visible: true, widgets: [
      button('Open', 10, { type: 'show_screen', screenId: 'Menu' }),
      createWidget('slider', { name: 'Volume', x: 10, y: 40, width: 50, height: 5, config: { ...bound('volume'), min: 0, max: 100, step: 1 } }),
      createWidget('toggle', { name: 'Sound', x: 10, y: 60, width: 30, height: 10, config: bound('sound') }),
    ] }),
    screen('Menu', { zIndex: 2, blockInput: true, backgroundColor: 'rgba(0, 0, 0, 0.5)', widgets: [
      button('Buy', 10, { type: 'toggle_screen', screenId: 'Bought' }), button('Close', 40, { type: 'hide_screen', screenId: 'Menu' }),
    ] }),
    screen('Bought', { zIndex: 1 }),
  ]);
  document.querySelector('canvas')!.focus();
});
const bought = (page: Page) => page.evaluate(() => window.running.session.ui()!.screens.visible().Bought);
const focused = (page: Page) => page.evaluate(() => document.activeElement?.ariaLabel ?? document.activeElement?.tagName);

test('a HUD leaves the keys to the game, and its controls work with the mouse', async ({ page }) => {
  await start(page);
  const slider = (await page.getByRole('slider', { name: 'Volume' }).boundingBox())!;
  const y = slider.y + slider.height / 2;
  await page.mouse.move(slider.x + slider.width * 0.25, y);
  await page.mouse.down();
  await page.mouse.move(slider.x + slider.width * 0.6, y + 40, { steps: 5 });
  expect(Math.abs(await state(page, 'volume') as number - 60)).toBeLessThanOrEqual(1);
  await page.mouse.up();
  await page.mouse.move(slider.x, y);
  expect(Math.abs(await state(page, 'volume') as number - 60)).toBeLessThanOrEqual(1);
  await page.getByRole('switch', { name: 'Sound' }).click();
  expect(await state(page, 'sound')).toBe(true);
  await page.keyboard.press('KeyW');
  expect(await page.evaluate(() => window.gameUi.heard)).toEqual(['keydown KeyW']);
  // Beside the controls the game gets the click.
  await page.mouse.click(slider.x + slider.width + 200, y);
  expect(await page.evaluate(() => window.gameUi.heard.at(-1))).toBe('pointerdown');
  // With Tab one gets there, and with Escape back.
  await page.getByRole('slider', { name: 'Volume' }).focus();
  await page.keyboard.press('ArrowRight');
  expect(await state(page, 'volume')).toBeGreaterThan(60);
  await page.keyboard.press('Escape');
  expect(await focused(page)).toBe('CANVAS');
});

test('a menu has the keys and the taps, and each press counts once', async ({ page }) => {
  await start(page);
  await page.getByRole('button', { name: 'Open' }).click();
  await expect.poll(() => focused(page)).toBe('Buy');
  // The engine lets go of every key when its canvas loses the focus.
  expect(await page.evaluate(() => window.gameUi.heard)).toEqual(['blur']);
  await settle(page);
  await page.keyboard.press('Enter');
  expect(await bought(page)).toBe(true);
  await page.keyboard.press('Space');
  expect(await bought(page)).toBe(false);
  await page.keyboard.down('Enter');
  for (let i = 0; i < 5; i += 1) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  expect(await bought(page)).toBe(true);
  await page.mouse.click(700, 500);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowUp');
  expect(await focused(page)).toBe('Buy');
  await page.keyboard.press('ArrowDown');
  expect(await focused(page)).toBe('Close');
  expect(await page.evaluate(() => window.gameUi.heard)).toEqual(['blur']);
  await page.keyboard.press('Enter');
  await expect.poll(() => focused(page)).toBe('CANVAS');
  await page.keyboard.press('KeyW');
  expect(await page.evaluate(() => window.gameUi.heard.at(-1))).toBe('keydown KeyW');
});

test('a key that is held when a menu opens presses nothing', async ({ page }) => {
  await start(page);
  await page.keyboard.down('Space');
  await page.evaluate(() => window.running.session.press({ type: 'show_screen', screenId: 'Menu' }));
  await expect.poll(() => focused(page)).toBe('Buy');
  await settle(page);
  await page.keyboard.down('Space');
  await page.keyboard.up('Space');
  expect(await bought(page)).toBe(false);
  await settle(page);
  await page.keyboard.press('Space');
  expect(await bought(page)).toBe(true);
});

test.describe('with a finger', () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 640 } });

  test('a tap is one press, and the second tap of two does not hit the menu that the first one opened', async ({ page }) => {
    // The time stands still but for what is let pass, however slow this machine is.
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(1000);
    await start(page);
    await page.clock.runFor(100);
    const { x, y, width, height } = (await page.getByRole('button', { name: 'Open' }).boundingBox())!;
    const [left, top] = [x + width / 2, y + height / 2];
    await page.touchscreen.tap(left, top);
    await page.clock.runFor(100);
    await expect(page.getByRole('dialog', { name: 'Menu' })).toBeVisible();
    await page.touchscreen.tap(left, top);
    expect(await bought(page)).toBe(false);
    await page.clock.runFor(350);
    await page.touchscreen.tap(left, top);
    expect(await bought(page)).toBe(true);
  });
});

for (const [width, height] of [[360, 640], [1440, 900]] as const) {
  test(`the UI builder shows each preset as the game does at ${width} by ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const differences = await page.evaluate(async () => {
      const wait = async () => { for (let count = 0; count < 5; count += 1) await new Promise(requestAnimationFrame); };
      // Without the layer of the conversation, which only a game has.
      const measure = () => [...document.querySelectorAll<HTMLElement>('#ui > :first-child *')].filter((element) => element.childElementCount === 0).map((element) => {
        const { left, top, width: w, height: h } = element.getBoundingClientRect();
        return [element.tagName, ...[left, top, w, h].map(Math.round), getComputedStyle(element).fontSize].join(' ');
      });
      const found: Record<string, number> = {};
      for (const kind of ['main_menu', 'pause_menu', 'inventory', 'dialog'] as const) {
        const one = { ...window.gameUi.preset(kind), visible: true };
        const { renderer, session } = window.gameUi.play([one]);
        await wait();
        const inGame = measure();
        renderer.destroy();
        session.stop();
        const design = window.gameUi.design(one);
        await wait();
        const designed = measure();
        design.destroy();
        if (JSON.stringify(inGame) !== JSON.stringify(designed)) return { kind, inGame, designed };
        found[kind] = designed.length;
      }
      return found;
    });
    for (const kind of ['main_menu', 'pause_menu', 'inventory', 'dialog']) expect(differences).toHaveProperty(kind);
    expect(Object.values(differences).every((count) => Number(count) > 1), JSON.stringify(differences)).toBe(true);
  });
}

for (const [name, value] of [['the player', POLICY], ['the editor', buildContentSecurityPolicy({ allowUnsafeEval: true })]] as const) {
  test.describe(name, () => {
    test.use({ policy: value });
    test(`nothing that a stranger writes in a screen loads anything, with the policy of ${name}`, async ({ page, requests }) => {
      const found = await page.evaluate(async () => {
        const { createWidget, play, screen } = window.gameUi;
        const evil = 'url(https://evil.test/a.png)';
        const style = Object.fromEntries(['backgroundColor', 'borderColor', 'color', 'textShadow', 'fontFamily', 'textAlign', 'overflow', 'fontWeight'].map((name) => [name, `red ${evil}`]));
        const colors = Object.fromEntries(['fillColor', 'trackColor', 'thumbColor', 'trackColorOn', 'trackColorOff', 'scrollbarColor'].map((name) => [name, evil]));
        const types = ['text', 'image', 'button', 'progress_bar', 'panel', 'grid', 'scroll_view', 'slider', 'toggle'] as const;
        const widgets = types.flatMap((type) => [evil, 'image-set("https://evil.test/b.png" 1x)', '\\75 rl(https://evil.test/c.png)', 'var(--x, url(https://evil.test/d.png))'].map((value) =>
          createWidget(type, { style: { ...style, backgroundColor: value, textShadow: `0 0 ${value}` } as never, config: { ...colors, src: 'https://evil.test/e.png', content: `<img src="https://evil.test/f.png">`, label: '<b>x</b>', direction: 'radial' } })));
        window.running = play([screen('S', { visible: true, backgroundColor: evil, widgets })]);
        window.running.session.ui()!.screens.change({ action: 'set_style', screen: 'S', widget: widgets[0].id, style: { backgroundColor: evil, color: 'red' } });
        await new Promise((resolve) => setTimeout(resolve, 300));
        const { innerHTML } = document.getElementById('ui')!;
        return { markup: document.querySelectorAll('#ui b, #ui img[src]').length, evil: innerHTML.replaceAll(/&lt;.*?&gt;/g, '').includes('evil.test'), color: innerHTML.includes('red') };
      });
      expect(found).toEqual({ markup: 0, evil: false, color: true });
      expect(requests).toEqual([]);
    });
  });
}

test('a small file that says it is a huge image is not decoded, and a real one is', async ({ page }) => {
  const images = await page.evaluate(async () => {
    const { createWidget, play, problems, screen } = window.gameUi;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    canvas.getContext('2d')!.fillRect(0, 0, 8, 8);
    const real = canvas.toDataURL('image/png');
    const bytes = Uint8Array.from(atob(real.split(',')[1]), (character) => character.charCodeAt(0));
    bytes.set([0, 0, 0x75, 0x30, 0, 0, 0x75, 0x30], 16);
    const huge = `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}`;
    window.running = play([screen('S', { visible: true, widgets: [real, huge].map((src) => createWidget('image', { config: { src, alt: 'picture' } })) })]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    return { widths: [...document.querySelectorAll('img')].map((image) => image.naturalWidth), problems: problems.length };
  });
  expect(images).toEqual({ widths: [8, 0], problems: 1 });
});

test('thousands of widgets that change in every frame leave the page time to react', async ({ page }) => {
  await page.evaluate(() => {
    const { createWidget, play, screen } = window.gameUi;
    const widgets = Array.from({ length: 5000 }, (_, index) => createWidget('text', { x: index % 100, y: Math.floor(index / 50), config: { content: '{{n}} '.repeat(20) } }));
    window.running = play([screen('S', { visible: true, widgets })]);
    let n = 0;
    const next = () => {
      window.running.session.write('n', n += 1);
      requestAnimationFrame(next);
    };
    next();
  });
  await page.waitForTimeout(500);
  const slowest = await page.evaluate(async () => {
    let longest = 0;
    for (let i = 0; i < 10; i += 1) {
      const before = performance.now();
      await new Promise((resolve) => setTimeout(resolve));
      longest = Math.max(longest, performance.now() - before);
    }
    return longest;
  });
  expect(slowest).toBeLessThan(1000);
});

test.describe('a conversation', () => {
  const talk = (text: string, answers: string[]) => ({
    talk: {
      id: 'talk', startNodeId: 'a', nodes: [
        { id: 'a', type: 'text', speaker: 'Guard', text, next: 'b' },
        { id: 'b', type: 'choice', speaker: 'Guard', text: 'Who are you?', choices: answers.map((answer, index) => ({ id: `c${index}`, text: answer, nextNodeId: 'c' })) },
        { id: 'c', type: 'text', speaker: 'Guard', text: 'Pass.', next: null },
      ],
    },
  });
  const start = (page: Page, trees: object) => page.evaluate((all) => {
    window.running = window.gameUi.play([], all);
    window.running.dialogue.startDialogue('talk');
  }, trees);
  const at = (page: Page) => page.evaluate(() => window.running.dialogue.get().runtime.currentNodeId);
  const box = (page: Page) => page.getByRole('dialog', { name: 'Conversation' });

  for (const [width, height] of [[360, 640], [640, 360], [1440, 900]] as const) {
    test(`fits and can be tapped at ${width} by ${height}, however much is said`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await start(page, talk('Halt! '.repeat(400), Array.from({ length: 20 }, (_, index) => `Answer ${index + 1} ${'x'.repeat(index * 5)}`)));
      const inside = async () => {
        const { x, y, width: w, height: h } = (await box(page).boundingBox())!;
        expect(Math.min(x, y)).toBeGreaterThanOrEqual(0);
        expect(x + w).toBeLessThanOrEqual(width);
        expect(y + h).toBeLessThanOrEqual(height);
        for (const button of await box(page).getByRole('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        expect(await box(page).evaluate((element) => [...element.querySelectorAll('*')].every((part) => part.scrollWidth <= part.clientWidth + 1 || getComputedStyle(part).display === 'inline'))).toBe(true);
      };
      await expect(box(page)).toBeFocused();
      await inside();
      await settle(page);
      await page.getByRole('button', { name: 'Continue' }).click();
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page.getByRole('group', { name: 'Guard: Who are you?' })).toBeFocused();
      await inside();
      await settle(page);
      await page.getByRole('button', { name: 'Answer 20' }).click();
      await expect.poll(() => at(page)).toBe('c');
    });
  }

  test('goes on with a tap anywhere, and none of it reaches the game', async ({ page }) => {
    await start(page, talk('Halt! '.repeat(50), ['A friend']));
    await expect(box(page)).toBeVisible();
    await settle(page);
    await page.evaluate(() => { window.gameUi.heard.length = 0; });
    await page.mouse.dblclick(20, 20);
    expect(await at(page)).toBe('b');
    await settle(page);
    await page.keyboard.press('1');
    await expect.poll(() => at(page)).toBe('c');
    await page.keyboard.press('Space');
    await page.keyboard.press('Enter');
    await expect(box(page)).toHaveCount(0);
    expect(await page.evaluate(() => window.gameUi.heard)).toEqual([]);
    await expect(page.locator('canvas')).toBeFocused();
  });

  test('is whole at once for someone who wants less movement', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await start(page, talk('Halt! '.repeat(400), ['A friend']));
    await expect.poll(() => page.evaluate(() => window.running.dialogue.get().runtime.typewriterComplete), { timeout: 2000 }).toBe(true);
  });
});
