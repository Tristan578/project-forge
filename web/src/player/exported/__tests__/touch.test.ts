/**
 * An exported game on a phone, with the bundle that goes into the file and a stand-in for the engine (#10632).
 * @vitest-environment node
 */
import { createRequire } from 'node:module';
import { beforeAll, expect, it } from 'vitest';
import type { ExportedGame } from '../main';

const requireCjs = createRequire(__filename);
const { bundleExportedPlayer } = requireCjs('../../../../scripts/exported-player-loader.cjs') as { bundleExportedPlayer(): Promise<{ code: string }> };
const { JSDOM } = requireCjs('jsdom') as { JSDOM: new (html: string, options: object) => { window: Window & typeof globalThis } };
let code = '';
beforeAll(async () => { ({ code } = await bundleExportedPlayer()); }, 30_000);

async function play(more: object) {
  const { window } = new JSDOM('<canvas id="game-canvas"></canvas>', { runScripts: 'outside-only', pretendToBeVisual: true });
  window.eval(`
    matchMedia = () => ({ matches: true });
    ResizeObserver = class { observe() {} disconnect() {} };
    Element.prototype.setPointerCapture = () => {};
    ${code}
    var emit, heard = [];
    var loadEngine = async () => ({ init_engine() {}, set_event_callback(callback) { emit = callback; }, handle_command: () => ({ success: true }) });
    document.querySelector('canvas').addEventListener('keydown', ({ code }) => heard.push(code));`);
  const game = window as unknown as {
    SpawnForgeGame: { play: (game: ExportedGame) => Promise<void> };
    loadEngine: ExportedGame['loadEngine']; emit: (event: object) => void; heard: string[];
  };
  await game.SpawnForgeGame.play({
    canvas: window.document.querySelector('canvas')!,
    scene: {
      entities: [{ entityId: 'hero', gameComponents: { components: [{ type: 'characterController', speed: 5 }] } }],
      inputBindings: { actions: { jump: { actionType: { type: 'Digital' }, sources: [{ type: 'Key', value: 'Space' }] } } },
      ...more,
    },
    loadEngine: game.loadEngine,
  });
  game.emit({ type: 'ENGINE_MODE_CHANGED', payload: { mode: 'play' } });
  return { window, heard: game.heard, touch: window.document.getElementById('touch')! };
}

it('has the controls of a published game, which are keys for the engine', async () => {
  const { window, heard, touch } = await play({});
  expect(touch.hidden).toBe(false);
  touch.querySelector('.button')!.dispatchEvent(new window.PointerEvent('pointerdown', { pointerId: 2, pointerType: 'touch' }));
  expect(heard).toEqual(['Space']);
  window.close();
});

it('has none when its creator turned them off', async () => {
  const { window, touch } = await play({ touchControls: { enabled: false } });
  expect(touch.hidden).toBe(true);
  expect(touch.children).toHaveLength(0);
  window.close();
});
