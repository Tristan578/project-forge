import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inflateRawSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import type { useEditorStore } from '@/stores/editorStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS, E2E_TIMEOUT_PIPELINE_LIVE_MS, E2E_TIMEOUT_WASM_MS } from '../constants';

type Store = typeof useEditorStore;

/** Won by walking. It also makes an object and colours one, which exported games could not do. */
const SCRIPT = `
let start = null;
function onStart() {
  forge.setColor(entityId, 1, 0.5, 0);
  forge.spawn('cube', { name: 'Marker', position: [3, 0, 0] });
}
function onUpdate() {
  const at = forge.getTransform(entityId)?.position;
  if (!at) return;
  start ??= at;
  const walked = Math.hypot(at[0] - start[0], at[2] - start[2]);
  forge.ui.showText('walked', 'Walked ' + walked.toFixed(1), 5, 5);
  if (walked > 1) forge.game.win();
}`;

/** The files of a ZIP that stores them as they are or packed, as ours does. */
function unzip(zip: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  for (let at = 0; zip.readUInt32LE(at) === 0x04034b50;) {
    const [size, nameLength, extraLength] = [zip.readUInt32LE(at + 18), zip.readUInt16LE(at + 26), zip.readUInt16LE(at + 28)];
    const from = at + 30 + nameLength + extraLength;
    const data = zip.subarray(from, from + size);
    files.set(zip.toString('utf8', at + 30, at + 30 + nameLength), zip.readUInt16LE(at + 8) === 8 ? inflateRawSync(data) : data);
    at = from + size;
  }
  return files;
}
const TYPES: Record<string, string> = { html: 'text/html', js: 'text/javascript', json: 'application/json', wasm: 'application/wasm' };

async function exportFrom(page: Page, format: string): Promise<Buffer> {
  await page.getByRole('button', { name: /export/i }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Export Game' });
  await dialog.getByRole('radio', { name: format }).check();
  const download = page.waitForEvent('download', { timeout: E2E_TIMEOUT_WASM_MS * 2 });
  await dialog.getByRole('button', { name: /^export/i }).last().click();
  return readFile(await (await download).path());
}

test.describe('an exported game', () => {
  test.describe.configure({ timeout: E2E_TIMEOUT_PIPELINE_LIVE_MS });

  // #10756. A single file for one, a ZIP for the other, so that both ways to load the engine are played.
  for (const [dimension, format] of [['3d', 'Single HTML File'], ['2d', 'ZIP Bundle']] as const) {
    test(`a ${dimension} game is won in the exported file, in the real engine @engine-smoke`, async ({ page, editor, context }) => {
      await editor.load();
      const walker = await page.evaluate((type) => {
        const state = (window.__EDITOR_STORE as Store).getState();
        if (!state.setCompletionMode('sandbox').ok) throw new Error('The scene did not become a sandbox');
        state.setProjectType(type);
        const id = state.spawnEntity('cube', 'Walker', [0, 1, 0]);
        if (!id) throw new Error('The engine did not spawn the walker');
        return id;
      }, dimension);
      // The engine keeps a script only for an object that is there.
      await expect.poll(() => page.evaluate((id) => Object.hasOwn((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes, id), walker)).toBe(true);
      await page.evaluate(([id, script]) => {
        const state = (window.__EDITOR_STORE as Store).getState();
        state.addGameComponent(id, { type: 'characterController', characterController: { speed: 5, jumpHeight: 2, gravityScale: 0, canDoubleJump: false } });
        state.setScript(id, script, true);
      }, [walker, SCRIPT] as const);
      await page.waitForTimeout(500);
      const exported = await exportFrom(page, format);
      // The engine has about 100 MB, and about 14 MB packed (#10676).
      expect(exported.length).toBeLessThan(30_000_000);

      const files = format === 'ZIP Bundle' ? unzip(exported) : new Map([['index.html', exported]]);
      const missing: string[] = [];
      const server = createServer((request, response) => {
        const name = decodeURIComponent((request.url ?? '/').slice(1)) || 'index.html';
        const body = files.get(name);
        if (!body) missing.push(name);
        response.writeHead(body ? 200 : 404, { 'content-type': TYPES[name.split('.').at(-1)!] ?? 'application/octet-stream' }).end(body);
      });
      await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
      const site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const game = await context.newPage();
      const elsewhere: string[] = [];
      game.on('request', (request) => {
        if (!request.url().startsWith(site) && !/^(blob|data):/.test(request.url())) elsewhere.push(request.url());
      });
      await page.close();
      await game.goto(site);
      await game.locator('body').click();
      const hud = game.locator('#hud');
      await expect(hud).toContainText('Walked 0.0', { timeout: E2E_TIMEOUT_WASM_MS * 2 });
      await game.locator('#game-canvas').click();
      await game.keyboard.down('KeyD');
      await expect(game.locator('#win')).toHaveText('You Win!', { timeout: E2E_TIMEOUT_INTERACTION_MS * 2 });
      await game.keyboard.up('KeyD');
      await game.getByRole('button', { name: 'Play again' }).click({ delay: 500 });
      await expect(game.locator('#win')).toHaveText('');
      await expect(hud).toContainText('Walked 0.0', { timeout: E2E_TIMEOUT_INTERACTION_MS });
      // The game is complete: it asks nobody else, and finds all of its own.
      expect(elsewhere).toEqual([]);
      expect(missing.filter((name) => name !== 'favicon.ico')).toEqual([]);
      await game.close();
      server.closeAllConnections();
      server.close();
    });
  }
});
