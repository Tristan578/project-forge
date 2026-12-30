/**
 * Writing a game brief by hand (idea.FR-1.OP-01, #10177): with real keys and real focus, and
 * without a request to the assistant.
 *
 * Tags: @ui @dev — no engine needed, because the brief is the editor's own.
 */
import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures/editor.fixture';
import fixture from '../../src/lib/game-creation/__fixtures__/idea-score3-v1-win.json';

const AI_ROUTES = /\/api\/(game\/decompose|chat|generate\/)/;
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

async function openPanel(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Panels', exact: true }).click();
  await page.getByText('Toggle Panels').locator('..').getByRole('button', { name: 'Game Brief', exact: true }).click();
  await page.keyboard.press('Escape');
  const panel = page.getByTestId('game-brief-panel');
  await expect(panel).toBeVisible();
  return panel;
}

/** Type into a field and leave it with Tab. */
async function write(panel: Locator, label: string, text: string) {
  const field = panel.getByLabel(label, { exact: true });
  await field.fill(text);
  await field.press('Tab');
}

async function tick(panel: Locator, group: string, categories: readonly string[]) {
  for (const category of categories) {
    const box = panel.getByRole('group', { name: group }).getByLabel(capital(category), { exact: true });
    await box.focus();
    await box.press('Space');
    await expect(box).toBeChecked();
  }
}

test.describe('Game brief by hand @ui @dev', () => {
  test.beforeEach(async ({ editor }) => {
    await editor.loadPage();
  });

  test('the overview, systems, scenes and entities are written without the assistant', async ({ page }) => {
    const requests: string[] = [];
    page.on('request', (request) => { if (AI_ROUTES.test(request.url())) requests.push(request.url()); });
    const panel = await openPanel(page);
    await panel.getByRole('button', { name: 'Create brief' }).click();
    await write(panel, 'Title', fixture.title);
    await write(panel, 'What the game is about', fixture.description);

    await panel.getByRole('button', { name: /^Systems/ }).click();
    for (const [index, system] of fixture.systems.entries()) {
      await panel.getByRole('button', { name: index === 0 ? 'World: open' : 'Add system', exact: true }).click();
      await panel.getByLabel('Kind', { exact: true }).selectOption(system.category);
      await write(panel, 'How it works, in a word or two', system.type);
      for (const [key, value] of Object.entries(system.config)) {
        await panel.getByLabel('New setting, such as speed', { exact: true }).fill(key);
        await page.keyboard.press('Enter');
        await write(panel, key, String(value));
      }
      await tick(panel, 'Needs these first', system.dependsOn);
      await expect(panel.getByRole('button', { name: `${capital(system.category)}: ${system.type}`, exact: true })).toBeVisible();
    }

    const [scene] = fixture.scenes;
    await panel.getByRole('button', { name: /^Scenes/ }).click();
    await panel.getByRole('button', { name: 'Main', exact: true }).click();
    await write(panel, 'Scene name', scene.name);
    await write(panel, 'What it is for', scene.purpose);
    await tick(panel, 'Systems at work here', scene.systems);
    for (const entity of scene.entities) {
      await panel.getByRole('button', { name: 'Add entity', exact: true }).click();
      await write(panel, 'Name', entity.name);
      await panel.getByLabel('Role', { exact: true }).selectOption(entity.role);
      await panel.getByLabel('Shape', { exact: true }).selectOption(entity.appearance);
      await tick(panel, 'Systems it uses', entity.systems);
      await expect(panel.getByRole('button', { name: `${entity.name} (${entity.role})`, exact: true })).toBeVisible();
    }

    await expect(panel.getByText(/things? to settle/)).toHaveCount(0);
    expect(requests).toEqual([]);
  });

  test('every control is reached with Tab, has a name and shows the focus, and axe finds nothing', async ({ page }) => {
    // Colours are compared right after each key press.
    await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' });
    const panel = await openPanel(page);
    await panel.getByRole('button', { name: 'Create brief' }).focus();
    await page.keyboard.press('Enter');

    /** Goes through the whole panel with Tab. */
    const walk = async (what: string) => {
      const controls = await panel.locator('button:enabled, input, select, textarea').count();
      expect(controls, what).toBeGreaterThan(3);
      await panel.getByRole('button', { name: 'Undo brief change' }).focus();
      // A mouse click before does not count as the keyboard. A key press does.
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      for (let stop = 0; stop < controls; stop += 1) {
        const focused = page.locator(':focus');
        await expect(focused, `${what}: stop ${stop + 1} of ${controls}`).toHaveAccessibleName(/\S/);
        // The ring of a checkbox is on the box that is drawn beside it.
        const look = (nodes: Element[]) => nodes.map((node) => `${getComputedStyle(node).boxShadow} ${getComputedStyle(node).outline}`).join('|');
        const handle = await focused.evaluateHandle((element) => [element, element.nextElementSibling].filter((node) => node !== null));
        const withFocus = await handle.evaluate(look);
        expect(await panel.evaluate((root) => root.contains(document.activeElement)), `${what}: stop ${stop + 1}`).toBe(true);
        await page.keyboard.press('Tab');
        expect(await handle.evaluate(look), `${what}: stop ${stop + 1} shows the focus`).not.toBe(withFocus);
      }
      expect(await panel.evaluate((root) => root.contains(document.activeElement)), `${what}: Tab leaves the panel`).toBe(false);
      const { violations } = await new AxeBuilder({ page }).include('[data-testid="game-brief-panel"]')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      expect(violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html.slice(0, 160)}`), what).toEqual([]);
    };
    const open = async (name: string | RegExp) => {
      await panel.getByRole('button', { name }).focus();
      await page.keyboard.press('Enter');
    };

    await walk('overview');
    await open(/^Systems/);
    await open('World: open');
    await walk('systems');
    await open(/^Scenes/);
    await open('Add scene');
    await open('Add entity');
    await walk('scenes');
  });

  test('nothing is cut off at 320 pixels', async ({ page }) => {
    const panel = await openPanel(page);
    await panel.getByRole('button', { name: 'Create brief' }).click();
    await panel.getByRole('button', { name: /^Systems/ }).click();
    await panel.getByRole('button', { name: 'World: open' }).click();
    // The panel itself, because the dock gives it a width of its own on a desktop.
    const overflow = await panel.evaluate((root) => {
      (root as HTMLElement).style.width = '320px';
      return [root, ...root.querySelectorAll('*')].some((node) => node.scrollWidth > 320);
    });
    expect(overflow).toBe(false);
  });
});
