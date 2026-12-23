/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@/test/utils/componentTestUtils';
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
  useProjectAssets.setState({ ...initial, projectId: 'p', storage: 'on' }, true);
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
    render(<ProjectFilesStatus />);
    expect(screen.getByRole('status').textContent).toBe('Loading files, 3 of 12Storing 1 file…');
  });

  it('does not call a file missing before the list has been read', () => {
    useProjectAssets.setState({ storage: 'unknown' });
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
      failedUploads: { a: { name: 'a.png', reason: 'The image is damaged.' } },
      failedRestores: { b: { name: 'b.png', reason: 'it could not be downloaded' } },
    });
    render(<ProjectFilesStatus />);
    expect(screen.getByText('a.png: The image is damaged.')).toBeDefined();
    expect(screen.getByText('b.png: it could not be downloaded')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
  });

  it('takes a missing file again', async () => {
    render(<ProjectFilesStatus />);
    expect(screen.getByRole('button', { name: 'Import hero.glb again' })).toBeDefined();
    fireEvent.change(screen.getByLabelText('File for hero.glb'), { target: { files: [new File(['x'], 'hero2.glb')] } });
    await waitFor(() => expect(restoreAsset).toHaveBeenCalledWith('hero', 'model', expect.stringContaining('base64,')));
  });
});
