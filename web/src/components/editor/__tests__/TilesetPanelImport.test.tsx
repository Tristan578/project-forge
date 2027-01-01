/**
 * Importing a tileset, with the real store: what the engine is sent, and what is kept.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@/test/utils/componentTestUtils';
import { useProjectAssets } from '@/lib/assets/projectAssets';
import { showError } from '@/lib/toast';
import { setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { TilesetPanel } from '../TilesetPanel';

vi.mock('@vercel/analytics', () => ({ track: vi.fn() }));
vi.mock('@/lib/toast', async (original) => ({ ...(await original<object>()), showError: vi.fn(), showInfo: vi.fn() }));

const editor = useEditorStore.getState();
const project = useProjectAssets.getState();
const engine = vi.fn();

/** Import a picture, and give what the engine was sent, by command. */
async function importTileset(commands: number) {
  const { container } = render(<TilesetPanel />);
  const picture = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'dungeon.png', { type: 'image/png' });
  fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [picture] } });
  await waitFor(() => expect(engine).toHaveBeenCalledTimes(commands));
  return Object.fromEntries(engine.mock.calls);
}

beforeEach(() => {
  engine.mockReset().mockReturnValue({ success: true });
  setCommandDispatcher(engine);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useEditorStore.setState(editor, true);
  useProjectAssets.setState(project, true);
});

describe('importing a tileset', () => {
  it('gives the engine the picture under the id of the tileset, so that tiles are drawn', async () => {
    const sent = await importTileset(2);
    const id = useEditorStore.getState().activeTilesetId;
    expect(sent.restore_asset).toEqual({ assetId: id, kind: 'texture', dataBase64: 'data:image/png;base64,iVBORw==' });
    expect(sent.set_tileset).toMatchObject({ assetId: id, name: 'dungeon' });
    // The engine takes nothing else as an id.
    expect(id).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    expect(await screen.findByTitle('Tile 0')).toBeInTheDocument();
  });

  it('stores the picture with the project under the same id', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    useProjectAssets.setState({ projectId: 'p', storage: 'on' });
    const sent = await importTileset(2);
    expect([...useProjectAssets.getState().uploading]).toEqual([sent.set_tileset.assetId]);
  });

  it('adds no tileset when the engine refuses the picture, and says why', async () => {
    engine.mockReturnValue({ success: false, error: 'the image is too large' });
    await importTileset(1);
    expect(useEditorStore.getState().tilesets).toEqual({});
    expect(showError).toHaveBeenCalledWith(expect.stringMatching(/dungeon\.png.*too large/));
  });
});
