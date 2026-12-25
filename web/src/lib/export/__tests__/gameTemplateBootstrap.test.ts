// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { ExportedGame } from '@/player/exported/main';
import { generateGameHTML } from '../gameTemplate';
import { getDefaultTouchPreset } from '../touchControls';

const scene = { entities: [{ id: 'fixture-entity' }] };
const options = {
  title: 'Bootstrap fixture', bgColor: '#000000', resolution: 'responsive' as const,
  sceneData: JSON.stringify(scene), player: '/* player */', includeDebug: false,
  projectType: '2d' as const,
  mobileTouchConfig: JSON.stringify({ ...getDefaultTouchPreset('platformer'), enabled: true, autoReduceQuality: true }),
};

/** Run the page's own module. The player is a stand-in: e2e/player/exported-game.spec.ts has the real one. */
async function start(html: string, { failure, armed = true }: { failure?: Error; armed?: boolean } = {}) {
  const page = new DOMParser().parseFromString(html, 'text/html');
  const source = page.querySelector('script[type="module"]')!.textContent!;
  const hooks = { initStart: vi.fn(), backend: vi.fn(), wasm: vi.fn(), sceneLoad: vi.fn(), sceneApplied: vi.fn(), fail: vi.fn(), frame: vi.fn() };
  const wasmOutput = { memory: {} };
  const engine = { default: vi.fn(async () => { if (failure) throw failure; return wasmOutput; }) };
  const play = vi.fn(async (game: ExportedGame) => {
    expect(await game.loadEngine()).toBe(engine);
    game.onSceneAccepted?.();
    game.onEvent?.('SCENE_LOADED', { name: 'Level' });
    game.onFrame?.(100);
  });
  const init = new Function('__import', 'window', 'document', 'navigator', 'console', 'SpawnForgeGame',
    `${source.replace(/\bimport\(/g, '__import(')}\nreturn init;`)(
    async () => engine, { __forgeSceneData: scene, ...(armed ? { __forgePerfHooks: hooks } : {}) }, page, {}, { error: vi.fn(), log: vi.fn() }, { play },
  ) as () => Promise<void>;
  await init();
  return { hooks, wasmOutput, page, play };
}

describe('the page of an exported game', () => {
  it('gives the player the scene, the settings and the engine, and shows the game', async () => {
    const { play, page } = await start(generateGameHTML(options));
    expect(play).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      canvas: page.getElementById('game-canvas'), scene, projectType: '2d', reduceQuality: true,
    }));
    expect(page.getElementById('loading')!.classList.contains('hidden')).toBe(true);
  });

  it('leaves the quality alone unless the author asked for less on a phone', async () => {
    const { play } = await start(generateGameHTML({ ...options, mobileTouchConfig: undefined, projectType: '3d' }));
    expect(play.mock.calls[0][0].reduceQuality).toBe(false);
    expect(play.mock.calls[0][0].projectType).toBeUndefined();
  });

  it('tells a performance capture of each step', async () => {
    const { hooks, wasmOutput } = await start(generateGameHTML(options));
    expect(hooks.initStart).toHaveBeenCalledOnce();
    expect(hooks.backend).toHaveBeenCalledWith('webgl2');
    expect(hooks.wasm).toHaveBeenCalledWith(wasmOutput);
    expect(hooks.sceneLoad).toHaveBeenCalledWith({ success: true });
    expect(hooks.sceneApplied).toHaveBeenCalledWith('Level');
    expect(hooks.frame).toHaveBeenCalledWith(100);
    expect(hooks.fail).not.toHaveBeenCalled();
  });

  it('says what went wrong, to the player and to a capture', async () => {
    const failure = new Error('WASM failed');
    const { hooks, page } = await start(generateGameHTML(options), { failure });
    expect(hooks.fail).toHaveBeenCalledWith(failure);
    expect(page.querySelector('#loading p')!.textContent).toContain('WASM failed');
    expect(page.getElementById('loading')!.classList.contains('hidden')).toBe(false);
  });

  it('needs no capture', async () => {
    const { play } = await start(generateGameHTML(options), { armed: false });
    expect(play.mock.calls[0][0].onFrame).toBeUndefined();
  });

  it('keeps the scene and the player inside their script tags', () => {
    const page = new DOMParser().parseFromString(generateGameHTML({
      ...options, player: 'window.a = "</script><b id=x>"', sceneData: JSON.stringify({ name: '</script><b id=y>' }),
    }), 'text/html');
    expect([page.getElementById('x'), page.getElementById('y')]).toEqual([null, null]);
  });
});
