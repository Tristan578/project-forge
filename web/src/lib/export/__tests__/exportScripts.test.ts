// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { exportGame } from '@/lib/export/exportEngine';
import { exportAsZip } from '@/lib/export/zipExporter';
import { DEFAULT_TOUCH_CONFIG } from '@/lib/play/touchLayout';
import { SCENE_EXPORTED_EVENT } from '@/lib/engine/sceneExportWire';
import { useEditorStore } from '@/stores/editorStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';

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
  expect(vi.mocked(exportAsZip).mock.calls[0][0]).toMatchObject({
    entities: [{ entityId: 'door', scriptData: script('old') }, { entityId: 'wall', scriptData: null }],
  });
});

it('says in the scene whether the creator wants controls on a phone', async () => {
  useEditorStore.setState({
    saveScene: (requestId) => {
      const json = JSON.stringify({ entities: [], touchControls: { enabled: false, stick: 'right', note: 'SECRET' } });
      window.dispatchEvent(new CustomEvent(SCENE_EXPORTED_EVENT, { detail: { requestId, json, name: 'Scene' } }));
    },
  });
  await exportGame({ title: 'Game', mode: 'zip', resolution: 'responsive', bgColor: '#000000', includeDebug: false });
  expect(vi.mocked(exportAsZip).mock.lastCall![0]).toMatchObject({ touchControls: { ...DEFAULT_TOUCH_CONFIG, enabled: false, stick: 'right' } });
  expect(JSON.stringify(vi.mocked(exportAsZip).mock.lastCall![0])).not.toContain('SECRET');
});

// The same rules as for a published game (`sceneForOthers.ts`).
it('leaves the names of uploaded files, prompts and other screens out of the game', async () => {
  useUIBuilderStore.getState().createScreen('Here');
  useUIBuilderStore.getState().createScreen('SECRET elsewhere');
  const other = useUIBuilderStore.getState().screens.find(({ name }) => name === 'SECRET elsewhere')!;
  useUIBuilderStore.getState().updateScreen(other.id, { sceneIds: ['other'] });
  useEditorStore.setState({
    engineMode: 'edit',
    saveScene: (requestId) => {
      const json = JSON.stringify({
        formatVersion: 3, sceneId: 'main', dialogue: '{"trees":{"a":"SECRET"}}', prefabDefinitions: ['SECRET'],
        assets: { a: { name: 'SECRET.png', source: { filename: 'SECRET.png', prompt: 'SECRET' } } },
        entities: [{ entityId: 'door', name: 'Door', assetRef: { assetId: 'a', assetName: 'SECRET.glb' }, scriptData: script('kept') }],
      });
      window.dispatchEvent(new CustomEvent(SCENE_EXPORTED_EVENT, { detail: { requestId, json, name: 'Scene' } }));
    },
  });
  await exportGame({ title: 'Game', mode: 'zip', resolution: 'responsive', bgColor: '#000000', includeDebug: false });
  const exported = JSON.stringify(vi.mocked(exportAsZip).mock.calls[0][0]);
  expect(exported).toContain('Here');
  expect(exported).toContain('kept');
  expect(exported).not.toContain('SECRET');
});
