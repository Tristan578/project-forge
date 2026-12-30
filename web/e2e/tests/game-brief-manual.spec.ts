/**
 * Writing a game brief by hand (idea.FR-1.OP-01, idea.FR-1.OP-04, #10177, #10178): with real
 * keys and real focus, and without a request to the assistant.
 *
 * Tags: @ui @dev — no engine needed, because the brief is the editor's own. Saving needs it,
 * because it exports the scene.
 */
import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_PIPELINE_LIVE_MS } from '../constants';
import { openPanel, storedProject } from '../helpers/gameBrief';
import fixture from '../../src/lib/game-creation/__fixtures__/idea-score3-v1-win.json';

const AI_ROUTES = /\/api\/(game\/decompose|chat|generate\/)/;
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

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

/** Writes the whole example, from the empty panel on. */
async function writeBrief(page: Page, panel: Locator) {
  const open = (name: string | RegExp) => panel.getByRole('button', { name, ...(typeof name === 'string' ? { exact: true } : {}) }).click();
  const choose = (label: string, value: string) => panel.getByLabel(label, { exact: true }).selectOption(value);

  await open('Create brief');
  await write(panel, 'Title', fixture.title);
  await write(panel, 'What the game is about', fixture.description);
  await write(panel, 'How it looks', fixture.styleDirective);

  await open(/^Systems/);
  for (const [index, system] of fixture.systems.entries()) {
    await open(index === 0 ? 'World: open' : 'Add system');
    await choose('Kind', system.category);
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
  await open(/^Scenes/);
  await open('Main');
  await write(panel, 'Scene name', scene.name);
  await write(panel, 'What it is for', scene.purpose);
  await tick(panel, 'Systems at work here', scene.systems);
  for (const entity of scene.entities) {
    await open('Add entity');
    await write(panel, 'Name', entity.name);
    await choose('Role', entity.role);
    await choose('Shape', entity.appearance);
    await tick(panel, 'Systems it uses', entity.systems);
    await expect(panel.getByRole('button', { name: `${entity.name} (${entity.role})`, exact: true })).toBeVisible();
  }

  await open(/^Assets/);
  for (const asset of fixture.assetManifest) {
    await open('Add asset');
    await choose('Type', asset.type);
    await write(panel, 'What it shows, or sounds like', asset.description);
    await choose('For', asset.entityRef);
    await write(panel, 'Style', asset.styleDirective);
    await choose('Priority', asset.priority);
    await write(panel, 'Stand-in until it is there, such as primitive:sphere', asset.fallback);
  }

  await open('How it ends');
  // It is the default, and counts as chosen only once somebody chooses it.
  await panel.getByRole('radio', { name: 'Win', exact: true }).focus();
  await page.keyboard.press('Space');
  await open('How it feels');
  await write(panel, 'Mood', fixture.feelDirective.mood);
  await choose('Pace', fixture.feelDirective.pacing);
  await choose('Weight of movement', fixture.feelDirective.weight);
  await write(panel, 'The game in one line', fixture.feelDirective.oneLiner);
  await open(/^Constraints/);
  for (const constraint of fixture.constraints) {
    await panel.getByLabel('New constraint', { exact: true }).fill(constraint);
    await page.keyboard.press('Enter');
  }
  await open('Limits');
  await write(panel, 'Tokens to spend, at most', String(fixture.budgets.tokenCeiling));
  await expect(panel.getByRole('button', { name: `Constraints (${fixture.constraints.length})`, exact: true })).toBeVisible();
  await expect(panel.getByText(/things? to settle/)).toHaveCount(0);
}

/** Without the ids, which the store makes. */
const withoutIds = (value: unknown) => JSON.parse(JSON.stringify(value), (key, item: unknown) => (key === 'id' ? undefined : item)) as unknown;

test.describe('Game brief by hand, saved and opened again [substituted: project server] @engine @engine-smoke', {
  annotation: [{ type: 'substitution', description: 'project server' }],
}, () => {
  test('a new session has the whole brief as it was written', async ({ browser }) => {
    // Two cold boots of the engine.
    test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS);
    const requests: string[] = [];
    const project = storedProject(browser, (page) => page.on('request', (request) => { if (AI_ROUTES.test(request.url())) requests.push(request.url()); }));

    await project.session(writeBrief);
    const written = project.brief();
    expect(withoutIds(written)).toEqual(withoutIds(fixture));

    await project.session(async (_page, panel) => {
      await expect(panel.getByLabel('Title', { exact: true })).toHaveValue(fixture.title);
      await expect(panel.getByRole('button', { name: 'Assets (1)', exact: true })).toBeVisible();
    });
    // The new session saved what it had opened.
    expect(project.brief()).toEqual(written);
    expect(requests).toEqual([]);
  });
});

test.describe('Game brief by hand @ui @dev', () => {
  test.beforeEach(async ({ editor }) => {
    await editor.loadPage();
  });

  test('the whole example is written without the assistant', async ({ page }) => {
    const requests: string[] = [];
    page.on('request', (request) => { if (AI_ROUTES.test(request.url())) requests.push(request.url()); });
    await writeBrief(page, await openPanel(page));
    expect(requests).toEqual([]);
  });

  test('every control is reached with Tab, has a name and shows the focus, and axe finds nothing', async ({ page }) => {
    // Colours are compared right after each key press.
    await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' });
    const panel = await openPanel(page);
    await panel.getByRole('button', { name: 'Create brief' }).focus();
    await page.keyboard.press('Enter');

    /** Goes through the whole panel with Tab. */
    const walk = async (what: string, inOneStop = 0) => {
      const controls = await panel.locator('button:enabled, input, select, textarea, summary').count() - inOneStop;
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
    await open(/^Assets/);
    await open('Add asset');
    await walk('assets');
    await open('How it ends');
    // The four modes are one stop, and the arrow keys go through them.
    await walk('ending', 3);
    await open('How it feels');
    await walk('feel');
    await open(/^Constraints/);
    await panel.getByLabel('New constraint', { exact: true }).fill('No enemies');
    await page.keyboard.press('Enter');
    await walk('constraints');
    await open('Limits');
    await walk('limits');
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
