/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@/test/utils/componentTestUtils';
import { importSky } from '@/lib/assets/importFiles';
import { useProjectAssets } from '@/lib/assets/projectAssets';
import { useEditorStore, type AssetMetadata } from '@/stores/editorStore';
import { ProjectFilesStatus } from '../ProjectFilesStatus';

vi.mock('@/lib/toast', () => ({ showInfo: vi.fn(), showPersistentError: vi.fn(), showError: vi.fn() }));

const hero: AssetMetadata = {
  id: 'hero', name: 'hero.glb', kind: 'gltf_model', fileSize: 5, source: { type: 'upload', filename: 'hero.glb' },
};
const initial = useProjectAssets.getState();
const restoreAsset = vi.fn(() => ({ success: true }));

beforeEach(() => {
  useProjectAssets.setState({ ...initial, projectId: 'p', storage: 'on', listRead: true }, true);
  useEditorStore.setState({ assetRegistry: { hero }, restoreAsset });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('ProjectFilesStatus', () => {
  it('is silent when everything is in place', () => {
    useProjectAssets.setState({ stored: new Set(['hero']) });
    const { container } = render(<ProjectFilesStatus />);
    expect(container.textContent).toBe('');
  });

  it('says that files are not kept when nothing is stored here', () => {
    useProjectAssets.setState({ storage: 'off', present: new Set(['hero']) });
    render(<ProjectFilesStatus />);
    expect(screen.getByText('Files you import here will not survive a reload.')).toBeDefined();
  });

  it('shows what is going on', () => {
    useProjectAssets.setState({ stored: new Set(['hero']), restoring: { done: 3, total: 12 }, uploading: new Set(['x']) });
    const { container } = render(<ProjectFilesStatus />);
    expect(container.textContent).toContain('Loading files, 3 of 12');
    // The count would be read out for every file.
    expect(screen.getByRole('status').textContent).toBe("Loading your project's filesStoring 1 file…");
  });

  it('does not call a file missing before the list has been read', () => {
    // An upload can end before the list is there.
    useProjectAssets.setState({ storage: 'on', listRead: false });
    const { container, rerender } = render(<ProjectFilesStatus />);
    expect(container.textContent).not.toContain('hero.glb');
    useProjectAssets.setState({ listFailed: true });
    rerender(<ProjectFilesStatus />);
    expect(screen.getByRole('alert').textContent).toContain('could not be loaded');
    expect(container.textContent).not.toContain('hero.glb');
  });

  it('names failed files with their reasons', () => {
    useProjectAssets.setState({
      stored: new Set(['hero']),
      failedUploads: { 'p/a': { name: 'a.png', reason: 'The image is damaged.', projectId: 'p', canRetry: true } },
      failedRestores: { b: { name: 'b.png', reason: 'it could not be downloaded' } },
    });
    render(<ProjectFilesStatus />);
    expect(screen.getByText('a.png: The image is damaged.')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Download: a.png' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Download: b.png' })).toBeNull();
    expect(screen.getByText('b.png: it could not be downloaded')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Retry: store these files' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Try again: load these files' })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss: a.png' }));
    expect(useProjectAssets.getState().failedUploads).toEqual({});
  });

  it('keeps the files of another project apart, and offers no retry for a refused one', () => {
    useProjectAssets.setState({
      stored: new Set(['hero']),
      failedUploads: {
        'p/a': { name: 'sfx-boom', reason: 'the editor could not use it', projectId: 'p', canRetry: false },
        'q/a': { name: 'theirs.png', reason: 'The upload was interrupted.', projectId: 'q', canRetry: true },
      },
    });
    render(<ProjectFilesStatus />);
    expect(screen.getByText('Not stored with your project:').parentElement!.textContent).not.toContain('theirs.png');
    expect(screen.getByText(/project you had open before/).parentElement!.textContent).toContain('theirs.png');
    expect(screen.queryByRole('button', { name: 'Retry: store these files' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry: store the files of the other project' })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss: theirs.png' }));
    expect(Object.keys(useProjectAssets.getState().failedUploads)).toEqual(['p/a']);
  });

  it('does not list a sky that was just imported', () => {
    useProjectAssets.setState({ stored: new Set(['hero']), storage: 'off' });
    const { environment } = useEditorStore.getState();
    const { assetId } = importSky({ setCustomSkybox: () => ({ success: true }) }, { name: 'dawn.png', data: 'data:image/png;base64,Ynl0ZXM=' });
    useEditorStore.setState({ environment: { ...environment, skyboxAssetId: assetId } });
    render(<ProjectFilesStatus />);
    expect(screen.queryByText(/were not stored/)).toBeNull();
    useEditorStore.setState({ environment });
  });

  it('offers no second try for a model that cannot be shown', () => {
    useProjectAssets.setState({ stored: new Set(['hero']), unusable: { hero: { name: 'hero.glb', reason: 'It is damaged.' } } });
    render(<ProjectFilesStatus />);
    expect(screen.getByText('hero.glb: It is damaged.')).toBeDefined();
    expect(screen.getByText(/Import a repaired copy/)).toBeDefined();
    expect(screen.queryAllByRole('button')).toEqual([]);
  });

  it('takes a missing file again', async () => {
    render(<ProjectFilesStatus />);
    expect(screen.getByRole('button', { name: 'Import: hero.glb' })).toBeDefined();
    fireEvent.change(screen.getByLabelText('File for hero.glb'), { target: { files: [new File(['x'], 'hero2.glb')] } });
    await waitFor(() => expect(restoreAsset).toHaveBeenCalledWith('hero', 'model', expect.stringContaining('base64,')));
  });
});
