// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { inflateRawSync } from 'node:zlib';
import { exportAsZip, supportsCompression } from './zipExporter';

// Mock dependencies
vi.mock('@/lib/export/exportedPlayer.bundle', () => ({ default: '/* player */' }));
vi.mock('./assetExtractor', () => ({
  extractAssets: vi.fn(async (sceneData) => ({
    modifiedScene: { ...sceneData, assetsExtracted: true },
    assets: [
      { relativePath: 'assets/image1.png', blob: new Blob(['test-image-1']) },
      { relativePath: 'assets/audio1.mp3', blob: new Blob(['test-audio-1']) },
    ],
  })),
}));


vi.mock('./loadingScreen', () => ({
  generateLoadingHtml: vi.fn(() => '<div id="loading-screen"><p class="progress-text">Loading...</p></div>'),
  generateLoadingScript: vi.fn(() => 'console.log("Loading script");'),
}));

// Mock fetch for WASM file loading
const mockFetch = vi.fn();

describe('zipExporter', () => {
  const mockSceneData = {
    entities: [
      { id: 1, name: 'Cube', type: 'cube' },
      { id: 2, name: 'Light', type: 'directional_light' },
    ],
  };

  const defaultOptions = {
    format: 'zip' as const,
    includeSourceMaps: false,
    compressTextures: false,
    title: 'Test Game',
    resolution: '1280x720' as const,
    bgColor: '#000000',
    includeDebug: false,
  };

  describe('exportAsZip', () => {
    beforeEach(() => {
      vi.clearAllMocks();
      mockFetch.mockImplementation(async () => new Response('engine'));
      global.fetch = mockFetch as unknown as typeof fetch;
    });

    afterEach(() => {
      delete (global as { fetch?: unknown }).fetch;
    });

    it('creates a valid ZIP blob', async () => {
      const blob = await exportAsZip(mockSceneData, defaultOptions);
      expect(blob).toBeInstanceOf(Blob);
      expect(blob.type).toBe('application/zip');
    });

    it('creates a ZIP with valid signature bytes', async () => {
      const blob = await exportAsZip(mockSceneData, defaultOptions);
      const buffer = await blob.arrayBuffer();
      const view = new DataView(buffer);
      // First 4 bytes should be PK\x03\x04 (local file header signature)
      expect(view.getUint32(0, true)).toBe(0x04034b50);
    });

    it('includes game.json in the archive', async () => {
      const blob = await exportAsZip(mockSceneData, defaultOptions);
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const text = new TextDecoder().decode(bytes);
      expect(text).toContain('game.json');
    });

    it('includes player.js in the archive', async () => {
      const blob = await exportAsZip(mockSceneData, defaultOptions);
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const text = new TextDecoder().decode(bytes);
      expect(text).toContain('player.js');
    });

    it('includes index.html in the archive', async () => {
      const blob = await exportAsZip(mockSceneData, defaultOptions);
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const text = new TextDecoder().decode(bytes);
      expect(text).toContain('index.html');
    });

    it('includes README.txt in the archive', async () => {
      const blob = await exportAsZip(mockSceneData, defaultOptions);
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const text = new TextDecoder().decode(bytes);
      expect(text).toContain('README.txt');
    });

    it('includes extracted assets', async () => {
      const blob = await exportAsZip(mockSceneData, defaultOptions);
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const text = new TextDecoder().decode(bytes);
      expect(text).toContain('assets/image1.png');
      expect(text).toContain('assets/audio1.mp3');
    });

    it('generates HTML with correct title', async () => {
      const blob = await exportAsZip(mockSceneData, {
        ...defaultOptions,
        title: 'My Awesome Game',
      });
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const text = new TextDecoder().decode(bytes);
      expect(text).toContain('My Awesome Game');
    });

    it('includes debug script when includeDebug is true', async () => {
      const blob = await exportAsZip(mockSceneData, {
        ...defaultOptions,
        includeDebug: true,
      });
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const text = new TextDecoder().decode(bytes);
      expect(text).toContain('window.onerror');
      expect(text).toContain('Debug mode enabled');
    });

    it('excludes debug script when includeDebug is false', async () => {
      const blob = await exportAsZip(mockSceneData, {
        ...defaultOptions,
        includeDebug: false,
      });
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const text = new TextDecoder().decode(bytes);
      expect(text).not.toContain('Debug mode enabled');
    });

    it('applies responsive canvas style', async () => {
      const blob = await exportAsZip(mockSceneData, {
        ...defaultOptions,
        resolution: 'responsive',
      });
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const text = new TextDecoder().decode(bytes);
      expect(text).toContain('width: 100vw; height: 100vh;');
    });

    it('applies 1920x1080 canvas style', async () => {
      const blob = await exportAsZip(mockSceneData, {
        ...defaultOptions,
        resolution: '1920x1080',
      });
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const text = new TextDecoder().decode(bytes);
      expect(text).toContain('width: 1920px; height: 1080px;');
    });

    it('applies 1280x720 canvas style', async () => {
      const blob = await exportAsZip(mockSceneData, {
        ...defaultOptions,
        resolution: '1280x720',
      });
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const text = new TextDecoder().decode(bytes);
      expect(text).toContain('width: 1280px; height: 720px;');
    });

    it('includes custom loading screen when provided', async () => {
      const customLoading = {
        backgroundColor: '#ff0000',
        progressBarColor: '#00ff00',
        progressStyle: 'spinner' as const,
        title: 'Loading Custom',
      };

      const blob = await exportAsZip(mockSceneData, {
        ...defaultOptions,
        customLoadingScreen: customLoading,
      });

      expect(blob).toBeInstanceOf(Blob);
    });

    it('generates README with game title', async () => {
      const blob = await exportAsZip(mockSceneData, {
        ...defaultOptions,
        title: 'Epic Adventure',
      });
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const text = new TextDecoder().decode(bytes);
      expect(text).toContain('Epic Adventure');
      expect(text).toContain('HOW TO PLAY:');
    });

    it('includes browser requirements in README', async () => {
      const blob = await exportAsZip(mockSceneData, defaultOptions);
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const text = new TextDecoder().decode(bytes);
      expect(text).toContain('REQUIREMENTS:');
      expect(text).toContain('WebGL2 or WebGPU');
    });

    it('includes local server instructions in README', async () => {
      const blob = await exportAsZip(mockSceneData, defaultOptions);
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const text = new TextDecoder().decode(bytes);
      expect(text).toContain('RUNNING ON A LOCAL SERVER:');
      expect(text).toContain('python -m http.server');
      expect(text).toContain('npx http-server');
    });

    it('escapes HTML in title', async () => {
      const blob = await exportAsZip(mockSceneData, {
        ...defaultOptions,
        title: '<script>alert("xss")</script>',
      });
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const text = new TextDecoder().decode(bytes);
      expect(text).toContain('&lt;script&gt;');
      expect(text).toContain('&lt;/script&gt;');
    });

    it('includes meta tags for mobile support', async () => {
      const blob = await exportAsZip(mockSceneData, defaultOptions);
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const text = new TextDecoder().decode(bytes);
      expect(text).toContain('name="viewport"');
      expect(text).toContain('mobile-web-app-capable');
      expect(text).toContain('apple-mobile-web-app-capable');
    });

    it('includes canvas element', async () => {
      const blob = await exportAsZip(mockSceneData, defaultOptions);
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const text = new TextDecoder().decode(bytes);
      expect(text).toContain('id="game-canvas"');
      expect(text).toContain('<canvas');
    });

    it('includes real WASM loading code', async () => {
      const blob = await exportAsZip(mockSceneData, defaultOptions);
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const text = new TextDecoder().decode(bytes);
      expect(text).toContain('engine-pkg-');
      expect(text).toContain('forge_engine.js');
      expect(text).toContain('forge_engine_bg.wasm');
      expect(text).toContain('<script src="player.js"></script>');
      expect(text).toContain('await SpawnForgeGame.play({');
    });

    it('includes scene loading via game.json fetch', async () => {
      const blob = await exportAsZip(mockSceneData, defaultOptions);
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const text = new TextDecoder().decode(bytes);
      expect(text).toContain("fetch('game.json')");
      expect(text).toContain('__forgeSceneData');
    });

    it('includes click-to-start for audio autoplay policy', async () => {
      const blob = await exportAsZip(mockSceneData, defaultOptions);
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const text = new TextDecoder().decode(bytes);
      expect(text).toContain('Click to start');
      expect(text).toContain("addEventListener('click'");
    });

    it('fetches WASM engine files during export', async () => {
      await exportAsZip(mockSceneData, defaultOptions);
      // The runtime builds, which are smaller than the editor's
      expect(mockFetch).toHaveBeenCalledWith('/engine-pkg-webgl2-runtime/forge_engine.js', { signal: undefined });
      expect(mockFetch).toHaveBeenCalledWith('/engine-pkg-webgl2-runtime/forge_engine_bg.wasm', { signal: undefined });
      expect(mockFetch).toHaveBeenCalledWith('/engine-pkg-webgpu-runtime/forge_engine.js', { signal: undefined });
      expect(mockFetch).toHaveBeenCalledWith('/engine-pkg-webgpu-runtime/forge_engine_bg.wasm', { signal: undefined });
    });

    it('includes WASM files when fetch succeeds', async () => {
      const fakeWasmJs = new Blob(['// WASM JS glue'], { type: 'application/javascript' });
      const fakeWasmBin = new Blob([new Uint8Array([0, 97, 115, 109])], { type: 'application/wasm' });

      mockFetch.mockImplementation(async (url: string) => {
        if (url.endsWith('.js')) return { ok: true, blob: async () => fakeWasmJs };
        if (url.endsWith('.wasm')) return { ok: true, blob: async () => fakeWasmBin };
        return { ok: false };
      });

      const blob = await exportAsZip(mockSceneData, defaultOptions);
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const text = new TextDecoder().decode(bytes);

      // Should contain the WASM file paths in the ZIP
      expect(text).toContain('engine-pkg-webgl2/forge_engine.js');
      expect(text).toContain('engine-pkg-webgl2/forge_engine_bg.wasm');
      expect(text).toContain('engine-pkg-webgpu/forge_engine.js');
      expect(text).toContain('engine-pkg-webgpu/forge_engine_bg.wasm');
    });

    it('takes both files of the editor build when the runtime build lacks one', async () => {
      mockFetch.mockImplementation(async (url: string) => (url.endsWith('-runtime/forge_engine_bg.wasm')
        ? new Response(null, { status: 404 })
        : new Response(url.includes('-runtime/') ? '// runtime glue' : '// editor file')));
      const text = await (await exportAsZip(mockSceneData, defaultOptions)).text();
      expect(text).toContain('// editor file');
      expect(text).not.toContain('// runtime glue');
    });

    it('leaves out a build that is not complete, and starts the other one', async () => {
      mockFetch.mockImplementation(async (url: string) => new Response('engine', { status: /webgpu.*\.wasm/.test(url) ? 404 : 200 }));
      const text = await (await exportAsZip(mockSceneData, defaultOptions)).text();
      expect(text).toContain("var variant = 'webgl2';");
      expect(text).not.toContain('engine-pkg-webgpu/');
    });

    it.each(['zip', 'pwa', 'embed'] as const)('makes no %s file without an engine', async (format) => {
      mockFetch.mockImplementation(async () => new Response(null, { status: 404 }));
      await expect(exportAsZip(mockSceneData, { ...defaultOptions, format })).rejects.toThrow('nothing was exported');
    });

    it('packs the engine, which unpacks to the same bytes (#10676)', async () => {
      const engine = Buffer.from(Uint8Array.from({ length: 400_000 }, (_, at) => at % 251));
      mockFetch.mockImplementation(async (url: string) => ({ ok: true, blob: async () => new Blob([url.endsWith('.wasm') ? engine : '// glue']) }));
      const onProgress = vi.fn();
      const zip = Buffer.from(await (await exportAsZip(mockSceneData, { ...defaultOptions, onProgress })).arrayBuffer());
      expect(zip.length).toBeLessThan(engine.length / 4);
      expect(onProgress.mock.calls).toEqual([['Adding the engine, part 1 of 2'], ['Adding the engine, part 2 of 2']]);

      // The directory at the end is what programs read.
      const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
      let at = zip.readUInt32LE(end + 16);
      for (let left = zip.readUInt16LE(end + 10); left > 0; left -= 1) {
        const [method, packed, size, nameLength, local] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20), zip.readUInt32LE(at + 24), zip.readUInt16LE(at + 28), zip.readUInt32LE(at + 42)];
        const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
        const from = local + 30 + nameLength;
        const data = zip.subarray(from, from + packed);
        expect([name, zip.readUInt32LE(local), zip.readUInt16LE(local + 8), zip.readUInt32LE(local + 18)]).toEqual([name, 0x04034b50, method, packed]);
        expect((method === 8 ? inflateRawSync(data) : data).length).toBe(size);
        if (name.endsWith('.wasm')) expect(inflateRawSync(data).equals(engine)).toBe(true);
        at += 46 + nameLength;
      }
      expect(at).toBe(end);
    });

    it('produces a ZIP with valid end-of-central-directory record', async () => {
      const blob = await exportAsZip(mockSceneData, defaultOptions);
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);

      // Find end-of-central-directory signature (0x06054b50)
      let foundEOCD = false;
      for (let i = bytes.length - 22; i >= 0; i--) {
        const view = new DataView(buffer, i);
        if (view.getUint32(0, true) === 0x06054b50) {
          foundEOCD = true;
          break;
        }
      }
      expect(foundEOCD).toBe(true);
    });

    it('propagates AbortError from WASM fetch instead of swallowing it', async () => {
      const controller = new AbortController();
      mockFetch.mockImplementation(async () => {
        throw new DOMException('The operation was aborted', 'AbortError');
      });

      await expect(
        exportAsZip(mockSceneData, { ...defaultOptions, signal: controller.signal }),
      ).rejects.toThrow('The operation was aborted');
    });

    it('includes the touch overlay element', async () => {
      const blob = await exportAsZip(mockSceneData, defaultOptions);
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const text = new TextDecoder().decode(bytes);
      expect(text).toContain('forge-touch-overlay');
    });
  });

  describe('supportsCompression', () => {
    it('returns true when CompressionStream is available', () => {
      const origWindow = global.window;
      global.window = { CompressionStream: class {} } as unknown as Window & typeof globalThis;
      expect(supportsCompression()).toBe(true);
      global.window = origWindow;
    });

    it('returns false when window is undefined', () => {
      const origWindow = global.window;
      delete (global as unknown as Record<string, unknown>).window;
      expect(supportsCompression()).toBe(false);
      global.window = origWindow;
    });
  });
});