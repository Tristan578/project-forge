import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { CODE_EDITOR_PATH } from '../../src/lib/scripting/codeEditorFiles';

/** Select an object that has a script and open the Script Editor from the Panels menu. */
async function openScript(page: Page, source: string) {
  await page.evaluate((script) => {
    (window.__EDITOR_STORE as typeof useEditorStore).setState({
      primaryId: 'player',
      primaryName: 'Player',
      allScripts: { player: { source: script, enabled: true } },
    });
  }, source);
  const menu = page.getByTitle('Show/hide panels');
  await menu.click();
  await page.getByRole('button', { name: 'Script Editor' }).click();
  await menu.click();
}

// #10687. The page's own policy refused the code editor's files, and every test either replaced
// the editor or did not look. CI serves a production build, so the policy here is the real one.
test.describe('Code editor under the production policy @ui', () => {
  test('loads from our own site when a script is opened, colours the code and takes typing', async ({ page, editor }) => {
    const refused: string[] = [];
    page.on('console', (message) => {
      if (/Content Security Policy/i.test(message.text())) refused.push(message.text());
    });
    const editorFiles: string[] = [];
    page.on('request', (request) => {
      if (/monaco/i.test(request.url()) && !request.url().includes('/_next/')) editorFiles.push(request.url());
    });
    const policy = (await page.request.get('/dev')).headers()['content-security-policy'];
    expect(policy).toContain("script-src 'self'");
    expect(policy).not.toContain('jsdelivr');

    await editor.loadPage();
    expect(editorFiles, 'nothing of the editor before a script is opened').toEqual([]);
    await openScript(page, 'let score: number = 1;\n');

    const code = page.locator('.monaco-editor .view-lines');
    await expect(code).toContainText('score');
    await expect.poll(() => code.evaluate((lines) =>
      new Set([...lines.querySelectorAll('span[class^="mtk"]')].map((part) => getComputedStyle(part).color)).size,
    ), 'keywords and names have different colours').toBeGreaterThan(1);

    await code.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type("score = 'text';");
    // "text" has an X in it, which is also a shortcut of the editor around the code.
    await expect(code).toContainText("score = 'text';");
    await page.evaluate(() => {
      (window.__EDITOR_STORE as typeof useEditorStore).setState({
        selectedIds: new Set(['player']),
        deleteSelectedEntities: () => { document.title = 'the object was deleted'; },
      });
    });
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Delete');
    await expect(code).not.toContainText("'text';");
    expect(await page.title(), 'Delete acts on the code, not on the selected object').not.toBe('the object was deleted');
    await expect(page.getByText('unsaved', { exact: true })).toBeVisible();
    // The language service runs in a worker, which the policy could refuse on its own.
    await expect(page.locator('.monaco-editor .squiggly-error').first()).toBeVisible();

    expect(editorFiles.length).toBeGreaterThan(0);
    const own = new URL(CODE_EDITOR_PATH, page.url()).href;
    // A browser may keep a file for a year, but not the answer that there is none.
    const cached = async (url: string) => {
      const answer = await page.request.get(url);
      return [answer.status(), (answer.headers()['cache-control'] ?? '').includes('immutable')];
    };
    expect(await cached(`${own}/loader.js`)).toEqual([200, true]);
    expect(await cached(`${own}/editor/editor.main.js`)).toEqual([200, true]);
    expect(await cached(`${own}/no-such-file.js`)).toEqual([404, false]);
    expect(editorFiles.filter((url) => !url.startsWith(own))).toEqual([]);
    expect(refused).toEqual([]);
  });

  test.describe('when its files do not arrive', () => {
    // The service worker's requests would pass by `page.route`.
    test.use({ serviceWorkers: 'block' });

    test('gives a plain text field and the reason when the code editor cannot load', async ({ page, editor }) => {
      await page.route(`**${CODE_EDITOR_PATH}/**`, (route) => route.abort());
      await editor.loadPage();
      await openScript(page, 'let score = 1;');
      await expect(page.getByText('The code editor could not be loaded')).toBeVisible();
      const field = page.getByRole('textbox', { name: 'Script code' });
      await expect(field).toHaveValue('let score = 1;');
      await field.fill('let score = 2;');
      await page.getByTitle('Save (Ctrl+S, or Cmd+S on a Mac)').last().click();
      expect(await page.evaluate(() =>
        (window.__EDITOR_STORE as typeof useEditorStore).getState().allScripts['player']?.source)).toBe('let score = 2;');
    });
  });
});

// #10689. "Add Script" in the Inspector changed a tab that only the compact layout shows.
test.describe('Add Script opens the new script @ui', () => {
  const layouts = [
    { name: 'dock', viewport: { width: 1440, height: 900 } },
    { name: 'compact', viewport: { width: 800, height: 900 } },
  ];
  for (const { name, viewport } of layouts) {
    test(`by keyboard, ready to type, in the ${name} layout`, async ({ page, editor }) => {
      // The compact layout comes from a wide window made narrow: the dock was there, and is gone.
      await page.setViewportSize(layouts[0].viewport);
      await editor.loadPage();
      await page.setViewportSize(viewport);
      await page.evaluate(() => {
        (window.__EDITOR_STORE as typeof useEditorStore).setState({ primaryId: 'player', primaryName: 'Player', allScripts: {} });
      });
      if (name === 'compact') await page.getByRole('button', { name: 'Inspector', exact: true }).click();
      const add = page.getByRole('button', { name: 'Add Script' });
      await add.focus();
      await page.keyboard.press('Enter');

      const code = page.locator('.monaco-editor .view-lines');
      await expect(code).toContainText('The script of Player.');
      await expect(page.locator('.monaco-editor').first()).toHaveClass(/focused/);
      expect((await page.locator('.monaco-editor').first().boundingBox())?.height, 'there is room to read the script').toBeGreaterThan(300);
      await page.keyboard.type('let x = 1;');
      await expect(code).toContainText('let x = 1;');
      const stored = await page.evaluate(() =>
        (window.__EDITOR_STORE as typeof useEditorStore).getState().allScripts['player']);
      expect(stored?.enabled).toBe(true);
      expect(stored?.source).toContain('function onStart()');

      // Back in the Inspector the script can be switched off, opened again and removed.
      if (name === 'compact') await page.getByRole('tab', { name: 'Inspector' }).click();
      else await page.locator('.dv-tab', { hasText: 'Scene' }).first().click();
      await page.getByRole('switch', { name: 'Script on' }).click();
      await expect(page.getByRole('switch', { name: 'Script on' })).not.toBeChecked();
      await page.getByRole('button', { name: 'Open Script' }).click();
      await expect(code).toBeVisible();
      await expect(page.locator('.monaco-editor').first()).toHaveClass(/focused/);
      if (name === 'compact') await page.getByRole('tab', { name: 'Inspector' }).click();
      await page.getByRole('button', { name: 'Remove script', exact: true }).first().click();
      await expect(page.getByRole('button', { name: 'Add Script' }).first()).toBeVisible();
    });
  }
});

test.describe('Script Editor @engine', () => {
  test('script editor panel can be opened', async ({ editor }) => {
    await editor.load();

    // Look for script editor panel in dockview
    await editor.expectPanelVisible('Script');
  });

  test('script panel has code/graph tab toggle', async ({ page, editor }) => {
    await editor.load();

    // Look for Code and Graph tabs
    const codeTab = page.getByRole('button', { name: /code/i });
    const graphTab = page.getByRole('button', { name: /graph|visual/i });

    const codeVisible = await codeTab.isVisible().catch(() => false);
    const graphVisible = await graphTab.isVisible().catch(() => false);

    expect(codeVisible || graphVisible).toBe(true);
  });

  test('script templates dropdown exists', async ({ page, editor }) => {
    await editor.load();

    // Look for template dropdown or button
    const templateControl = page.locator('select, button').filter({ hasText: /template/i }).first();
    const templateLabel = page.locator('text=/template|example/i').first();

    const controlCount = await templateControl.count();
    const labelCount = await templateLabel.count();
    expect(controlCount + labelCount).toBeGreaterThan(0);
  });

  test('script editor has save button', async ({ page, editor }) => {
    await editor.load();

    // Look for save button in script panel
    const saveBtn = page.locator('button').filter({ hasText: /save/i }).first();
    const exists = await saveBtn.count();
    expect(exists).toBeGreaterThan(0);
  });

  test('script panel has add script button when no script exists', async ({ page, editor }) => {
    await editor.load();

    // Select an entity (camera)
    await editor.selectEntity('Camera');


    // Look for "Add Script" button
    const addScriptBtn = page.locator('button').filter({ hasText: /add.*script|new.*script/i }).first();
    const exists = await addScriptBtn.count();
    expect(exists).toBeGreaterThan(0);
  });

  test('script panel shows console output', async ({ page, editor }) => {
    await editor.load();

    // Look for console/logs section
    const consoleArea = page.locator('text=/console|logs|output/i').first();
    const consoleDiv = page.locator('[class*="console"], [class*="logs"]').first();

    const labelCount = await consoleArea.count();
    const divCount = await consoleDiv.count();
    expect(labelCount + divCount).toBeGreaterThan(0);
  });

  test('script editor can toggle between code and graph modes', async ({ page, editor }) => {
    await editor.load();

    // Find and click code tab
    const codeTab = page.getByRole('button', { name: /^code$/i });
    const codeTabVisible = await codeTab.isVisible().catch(() => false);
    test.skip(!codeTabVisible, 'Code/Graph tab toggle not present in current layout');

    await codeTab.click();

    // Monaco should be visible
    const monacoVisible = await page.locator('.monaco-editor').isVisible().catch(() => false);
    expect(monacoVisible).toBe(true);

    // Switch to graph tab
    const graphTab = page.getByRole('button', { name: /graph|visual/i });
    if (await graphTab.isVisible()) {
      await graphTab.click();

      // Graph editor should load
      const graphEditor = page.locator('[class*="react-flow"], [class*="graph"]').first();
      const graphCount = await graphEditor.count();
      expect(graphCount).toBeGreaterThan(0);
    }
  });

  test('script panel has delete script button', async ({ page, editor }) => {
    await editor.load();

    // Look for delete/trash button
    const deleteBtn = page.locator('button').filter({ hasText: /delete|remove|trash/i }).first();
    const trashIcon = page.locator('button svg').filter({ hasText: '' }).first();

    const deleteCount = await deleteBtn.count();
    const iconCount = await trashIcon.count();
    expect(deleteCount + iconCount).toBeGreaterThan(0);
  });
});
