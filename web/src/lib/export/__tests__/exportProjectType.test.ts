// @vitest-environment jsdom
/**
 * An exported 2D game must carry its project dimension (#10013): the scene
 * file does not, and without `set_project_type` the engine has no 2D camera,
 * so every sprite is invisible. Measured on the real engine with the pinned
 * perf-2d@1 fixture: 2 distinct colours on screen without it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportGame } from '@/lib/export/exportEngine';
import { handleTransformEvent } from '@/hooks/events/transformEvents';
import { useEditorStore } from '@/stores/editorStore';
import { exportAsZip } from '@/lib/export/zipExporter';
import type { GetFn, SetFn } from '@/hooks/events/types';

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: { getState: vi.fn(), setState: vi.fn(), subscribe: vi.fn() },
}));
vi.mock('@/lib/storage/autoSave', () => ({ keepRecoveryCopy: vi.fn(), recoverySceneLoaded: vi.fn(), recoverySceneReplaced: vi.fn(), isRecoverySettling: vi.fn(() => false) }));
vi.mock('@/lib/export/exportedPlayer.bundle', () => ({ default: '/* player */' }));
vi.mock('@/lib/export/zipExporter', () => ({ exportAsZip: vi.fn(async () => new Blob(['game'])) }));

function editorWithProjectType(projectType: '2d' | '3d') {
  const editor = {
    autoSaveEnabled: false,
    allScripts: {},
    mobileTouchConfig: null,
    projectType,
    saveScene: vi.fn((id?: string) => {
      handleTransformEvent(
        'SCENE_EXPORTED',
        { requestId: id, name: 'Scene', json: JSON.stringify({ formatVersion: 3, entities: [] }) },
        vi.fn() as SetFn,
        (() => editor) as unknown as GetFn,
      );
    }),
  };
  vi.mocked(useEditorStore.getState).mockReturnValue(editor as unknown as ReturnType<typeof useEditorStore.getState>);
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
});

describe('exportGame passes the project dimension to the exporter', () => {
  it.each(['2d', '3d'] as const)('forwards projectType %s to the ZIP exporter', async (projectType) => {
    editorWithProjectType(projectType);
    await exportGame({ title: 'Game', mode: 'zip', resolution: 'responsive', bgColor: '#000000', includeDebug: false });
    expect(exportAsZip).toHaveBeenCalledTimes(1);
    expect(vi.mocked(exportAsZip).mock.calls[0][1]).toMatchObject({ projectType });
  });
});

/**
 * The single-HTML path does not go through `exportAsZip`: `exportGame` hands
 * `store.projectType` to the real `generateGameHTML`, which gives it to the player. Asserted on the page itself, not on a spy, so a dropped
 * forward and a template that stops honouring it both go red.
 */
describe('exportGame carries the project dimension into a single-HTML game', () => {
  const SWITCH_TO_2D = "projectType: '2d',";

  beforeEach(() => {
    // fetchWasmForInlining refuses to build the page without at least one
    // engine variant; any bytes will do, the page is inspected as text.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('forge_engine.js')) return { ok: true, text: async () => '// glue' };
        if (url.endsWith('forge_engine_bg.wasm')) return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
        return { ok: false };
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function singleHtml(): Promise<string> {
    const blob = await exportGame({
      title: 'Game',
      mode: 'single-html',
      resolution: 'responsive',
      bgColor: '#000000',
      includeDebug: false,
    });
    expect(exportAsZip).not.toHaveBeenCalled();
    expect(blob.type).toBe('text/html');
    return blob.text();
  }

  it('a 2D project boots the exported engine into 2D after the scene loads', async () => {
    editorWithProjectType('2d');
    const html = await singleHtml();
    expect(html.split(SWITCH_TO_2D)).toHaveLength(2);
  });

  it('takes both files of the editor build when the runtime build lacks one', async () => {
    editorWithProjectType('3d');
    vi.mocked(fetch).mockImplementation(async (url) => (String(url).endsWith('-runtime/forge_engine_bg.wasm')
      ? new Response(null, { status: 404 })
      : new Response(String(url).includes('-runtime/') ? '// runtime glue' : '// editor glue')));
    const html = await singleHtml();
    expect(html).toContain(btoa('// editor glue'));
    expect(html).not.toContain(btoa('// runtime glue'));
  });

  // #10676: the engine was in the page as it is, and a small game had 259 MB.
  it('packs the engine, says so while it does, and the page unpacks the same engine', async () => {
    editorWithProjectType('3d');
    const engine = Uint8Array.from({ length: 400_000 }, (_, at) => at % 251);
    vi.mocked(fetch).mockImplementation(async (url) => (String(url).endsWith('.wasm') ? new Response(engine) : new Response('// glue')));
    const steps: string[] = [];
    const blob = await exportGame({
      title: 'Game', mode: 'single-html', resolution: 'responsive', bgColor: '#000000', includeDebug: false, onProgress: (step) => steps.push(step),
    });
    expect(steps).toEqual(['Adding the engine, part 1 of 2', 'Adding the engine, part 2 of 2']);
    const html = await blob.text();
    expect(html.length).toBeLessThan(engine.length / 4);

    const page = new DOMParser().parseFromString(html, 'text/html');
    const glue = { default: vi.fn(async (_bytes: ArrayBuffer) => ({})) };
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:glue', revokeObjectURL: () => undefined });
    const init = new Function('__import', 'document', 'navigator', 'SpawnForgeGame',
      `${page.querySelector('script[type="module"]')!.textContent!.replace(/\bimport\(/g, '__import(')}\nreturn init;`)(
      async () => glue, page, { gpu: {} }, { play: (game: { loadEngine: () => Promise<unknown> }) => game.loadEngine() },
    ) as () => Promise<void>;
    await init();
    expect(glue.default).toHaveBeenCalledOnce();
    expect(Buffer.from(glue.default.mock.calls[0][0]).equals(Buffer.from(engine))).toBe(true);
  });

  it('a 3D project exports the same boot sequence with no project-type switch', async () => {
    editorWithProjectType('3d');
    const html = await singleHtml();
    expect(html).toContain('await SpawnForgeGame.play({');
    expect(html).not.toContain(SWITCH_TO_2D);
  });
});
