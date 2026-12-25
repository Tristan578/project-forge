import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';

type Store = typeof useEditorStore;

/** What the server was asked, in order. */
type Requests = Array<{ call: string; body: Record<string, unknown> | null }>;

/** Answers as the routes do. Another game has the link that comes from the title. */
async function standInServer(page: Page): Promise<Requests> {
  const requests: Requests = [];
  await page.route('**/api/projects/p1', async (route) => {
    requests.push({ call: 'save', body: route.request().postDataJSON() as Record<string, unknown> });
    await route.fulfill({ json: { id: 'p1', updatedAt: new Date().toISOString() } });
  });
  await page.route('**/api/publish/list', (route) => route.fulfill({ json: { publications: [] } }));
  await page.route('**/api/publish/check-slug*', async (route) => {
    const slug = new URL(route.request().url()).searchParams.get('slug')!;
    await route.fulfill({ json: { address: `/play/me/${slug}`, ...(slug === 'maze-run' ? { available: false, suggestion: 'maze-run-2' } : { available: true }) } });
  });
  await page.route('**/api/publish', async (route) => {
    const body = route.request().postDataJSON() as { slug: string };
    requests.push({ call: 'publish', body });
    await route.fulfill({ json: { publication: { url: `/play/me/${body.slug}` } } });
  });
  return requests;
}

/** An open project, and one scene as the editor hands it over: the engine's own, with the project's conversations. */
async function openProject(page: Page, scene: object = { entities: [{ name: 'edited' }] }): Promise<void> {
  await page.waitForFunction(() => typeof window.__FORGE_SET_DISPATCH === 'function');
  await page.evaluate((parts) => {
    window.__FORGE_SET_DISPATCH!((command: string, payload: unknown) => {
      if (command === 'export_scene') {
        const { requestId } = payload as { requestId?: string };
        queueMicrotask(() => window.dispatchEvent(new CustomEvent('forge:scene-exported', {
          detail: { json: JSON.stringify({ formatVersion: 3, metadata: { name: 'Maze Run' }, ...parts }), name: 'Maze Run', requestId },
        })));
      }
      return { success: true };
    });
    const store = window.__EDITOR_STORE as Store;
    store.getState().setProjectId('p1');
    store.setState({ projectName: 'Maze Run', sceneName: 'Level 1', engineMode: 'edit' });
  }, scene);
}

// #10653: nothing in the editor opened the dialog, and only its unit tests knew that it existed.
test.describe('Publish button [substituted: engine] [substituted: server] @ui', {
  annotation: [
    { type: 'substitution', description: 'engine' },
    { type: 'substitution', description: 'server' },
  ],
}, () => {
  for (const [name, viewport] of [['wide', { width: 1280, height: 720 }], ['narrow', { width: 320, height: 640 }]] as const) {
    test(`saves, publishes and shows the link, starting at the toolbar (${name})`, async ({ page, editor }) => {
      await page.setViewportSize(viewport);
      const requests = await standInServer(page);
      await editor.loadPage();
      await openProject(page);

      const button = page.getByRole('button', { name: 'Publish', exact: true });
      await expect(button).toBeInViewport({ ratio: 1 });
      await button.click();
      const dialog = page.getByRole('dialog', { name: 'Publish your game' });
      await expect(dialog.getByLabel('Title')).toHaveValue('Maze Run');
      await expect(dialog.getByLabel('Link')).toHaveValue('maze-run-2');
      await dialog.getByRole('button', { name: 'Publish', exact: true }).click();

      const done = page.getByRole('dialog', { name: 'Your game is published' });
      await expect(done.getByRole('link')).toHaveAttribute('href', /\/play\/me\/maze-run-2$/);
      await expect(done.getByRole('button', { name: 'Copy link' })).toBeInViewport({ ratio: 1 });
      expect(requests.map(({ call }) => call)).toEqual(['save', 'publish']);
      expect(requests[0].body).toMatchObject({ sceneData: { entities: [{ name: 'edited' }] } });
      expect(requests[1].body).toMatchObject({ projectId: 'p1', title: 'Maze Run', slug: 'maze-run-2' });
    });
  }

  // #10650: whoever publishes has to know which conversations others can read.
  test('names the conversations that go out, and only those', async ({ page, editor }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    const requests = await standInServer(page);
    await editor.loadPage();
    const tree = (id: string, name: string) => ({ id, name, startNodeId: 'n', variables: {}, nodes: [{ id: 'n', type: 'text', speaker: 'Guard', text: 'Halt!', next: null }] });
    await openProject(page, {
      entities: [{ entityId: 's', name: 'Guard', scriptData: { source: 'forge.dialogue.start("gate")', enabled: true } }],
      dialogue: JSON.stringify({ version: 1, trees: { gate: tree('gate', 'At the gate'), draft: tree('draft', 'Secret ending') } }),
    });
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Publish your game' });
    await expect(dialog.getByRole('listitem').filter({ hasText: 'At the gate' })).toBeVisible();
    await expect(dialog).toContainText('can read every line');
    await expect(dialog).toContainText('With “Publish” you agree to that.');
    await expect(dialog).not.toContainText('Secret ending');
    await dialog.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Your game is published' })).toBeVisible();
    expect(requests.at(-1)).toMatchObject({ call: 'publish', body: { publicConversations: ['gate'] } });
  });

  test('publishes nothing when the project cannot be saved', async ({ page, editor }) => {
    const requests = await standInServer(page);
    await page.route('**/api/projects/p1', (route) => route.fulfill({ status: 500, body: '{}' }));
    await editor.loadPage();
    await openProject(page);
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Publish your game' });
    await dialog.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('Nothing was published');
    expect(requests).toEqual([]);
  });
});
