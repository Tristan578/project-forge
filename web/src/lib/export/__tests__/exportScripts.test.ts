// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { exportGame } from '@/lib/export/exportEngine';
import { bundleScripts } from '@/lib/export/scriptBundler';
import { exportAsZip } from '@/lib/export/zipExporter';
import { SCENE_EXPORTED_EVENT } from '@/lib/engine/sceneExportWire';
import { useEditorStore } from '@/stores/editorStore';

vi.mock('@/lib/export/scriptBundler', () => ({ bundleScripts: vi.fn(() => ({ code: '' })) }));
vi.mock('@/lib/export/zipExporter', () => ({ exportAsZip: vi.fn(async () => new Blob(['game'])) }));

const script = (source: string) => ({ source, enabled: true, template: null });

beforeEach(() => vi.clearAllMocks());

// #10615: during Play the engine answers with the scene from before Play. A script that
// was edited since is newer in the store, and the game would run it in the older scene.
it('takes the scripts of the exported scene, not those of the store', async () => {
  useEditorStore.setState({
    engineMode: 'play',
    allScripts: { door: script('new'), made: script('by the game') },
    saveScene: (requestId) => {
      const json = JSON.stringify({ entities: [{ entityId: 'door', scriptData: script('old') }, { entityId: 'wall', scriptData: null }] });
      window.dispatchEvent(new CustomEvent(SCENE_EXPORTED_EVENT, { detail: { requestId, json, name: 'Scene' } }));
    },
  });
  await exportGame({ title: 'Game', mode: 'zip', resolution: 'responsive', bgColor: '#000000', includeDebug: false });
  const authored = { door: script('old') };
  expect(bundleScripts).toHaveBeenCalledExactlyOnceWith(authored);
  expect(vi.mocked(exportAsZip).mock.calls[0][1]).toEqual(authored);
});
