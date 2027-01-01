/**
 * Render tests for SpriteInspector component.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@/test/utils/componentTestUtils';
import { SpriteInspector } from '../SpriteInspector';
import { useEditorStore } from '@/stores/editorStore';
import { builtinPictureUrl } from '@/lib/sprite/builtinSpritePictures';
import { keepSentPicture, nameSentPicture } from '@/lib/sprite/uploadedPictures';
import type { SpriteData } from '@/stores/slices/types';
import { expectEveryLabelForResolves } from './formControlA11y';

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: vi.fn(() => ({})),
}));

vi.mock('../PixelArtEditor', () => ({
  PixelArtEditor: () => null,
}));


const defaultSortingLayers = [
  { name: 'Background', order: 0, visible: true },
  { name: 'Default', order: 1, visible: true },
  { name: 'Foreground', order: 2, visible: true },
];

const baseSpriteData: SpriteData = {
  textureAssetId: null,
  colorTint: [1, 1, 1, 1],
  flipX: false,
  flipY: false,
  customSize: null,
  sortingLayer: 'Default',
  sortingOrder: 0,
  anchor: 'center',
};

describe('SpriteInspector', () => {
  const mockSetSpriteData = vi.fn();
  const mockLoadTexture = vi.fn();

  function setupStore({
    primaryId = 'entity-1' as string | null,
    spriteData = baseSpriteData as SpriteData | null,
    sortingLayers = defaultSortingLayers,
    assetRegistry = {} as Record<string, { id: string; name: string; kind: string }>,
  } = {}) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(useEditorStore).mockImplementation((selector: any) => {
      const sprites: Record<string, SpriteData> = {};
      if (primaryId && spriteData) {
        sprites[primaryId] = spriteData;
      }
      const state = {
        primaryId,
        sprites,
        sortingLayers,
        assetRegistry,
        setSpriteData: mockSetSpriteData,
        loadTexture: mockLoadTexture,
      };
      return typeof selector === 'function' ? selector(state) : state;
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('returns null when no primaryId', () => {
    setupStore({ primaryId: null });
    const { container } = render(<SpriteInspector />);
    expect(container.firstChild).toBeNull();
  });

  it('returns null when no spriteData', () => {
    setupStore({ spriteData: null });
    const { container } = render(<SpriteInspector />);
    expect(container.firstChild).toBeNull();
  });

  it('renders Sprite heading', () => {
    setupStore();
    render(<SpriteInspector />);
    expect(screen.getByText('Sprite').textContent).toBe('Sprite');
  });

  it('shows the picture of the sprite with its name, and all others to choose from', () => {
    setupStore({ spriteData: { ...baseSpriteData, textureAssetId: 'builtin:fox' } });
    const { container } = render(<SpriteInspector />);
    const chosen = screen.getByTestId('chosen-picture');
    expect(chosen.textContent).toBe('Fox');
    expect(chosen.querySelector('img')!.src).toBe(builtinPictureUrl('fox'));
    expect(screen.getByRole('radio', { name: 'Fox' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'Berry' }));
    expect(mockSetSpriteData).toHaveBeenLastCalledWith('entity-1', expect.objectContaining({ textureAssetId: 'builtin:berry' }));
    fireEvent.click(screen.getByRole('radio', { name: 'None (plain square)' }));
    expect(mockSetSpriteData).toHaveBeenLastCalledWith('entity-1', expect.objectContaining({ textureAssetId: null }));
    expectEveryLabelForResolves(container);
  });

  it('shows a picture of the author, and says when it only knows the name', () => {
    keepSentPicture('player.png', 'data:image/png;base64,AAAA');
    nameSentPicture('player.png', 'asset-1');
    setupStore({
      spriteData: { ...baseSpriteData, textureAssetId: 'asset-1' },
      assetRegistry: {
        'asset-1': { id: 'asset-1', name: 'player.png', kind: 'texture' },
        'asset-2': { id: 'asset-2', name: 'from-before.png', kind: 'texture' },
        'asset-3': { id: 'asset-3', name: 'jump.wav', kind: 'audio' },
      },
    });
    render(<SpriteInspector />);
    expect(screen.getByTestId('chosen-picture').querySelector('img')!.src).toBe('data:image/png;base64,AAAA');
    expect(screen.getByRole('radio', { name: 'from-before.png' })).not.toBeChecked();
    expect(screen.queryByRole('radio', { name: 'jump.wav' })).toBeNull();
  });

  it('says that a picture is not there, instead of showing another', () => {
    setupStore({ spriteData: { ...baseSpriteData, textureAssetId: 'gone' } });
    render(<SpriteInspector />);
    expect(screen.getByTestId('chosen-picture').textContent).toContain('not in this scene');
    expect(screen.getAllByRole('radio').some((radio) => (radio as HTMLInputElement).checked)).toBe(false);
  });

  it('offers to upload and to draw one', () => {
    setupStore();
    render(<SpriteInspector />);
    expect(screen.getByTestId('chosen-picture').textContent).toBe('None (plain square)');
    expect(screen.getByRole('button', { name: 'Upload picture' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Draw pixel art' })).toBeInTheDocument();
  });

  it('renders Appearance section', () => {
    setupStore();
    render(<SpriteInspector />);
    expect(screen.getByText('Appearance').textContent).toBe('Appearance');
  });

  it('renders Color Tint label', () => {
    setupStore();
    render(<SpriteInspector />);
    expect(screen.getByText('Color Tint').textContent).toBe('Color Tint');
  });

  it('renders Flip X and Flip Y checkboxes', () => {
    setupStore();
    render(<SpriteInspector />);
    expect(screen.getByText('Flip X').textContent).toBe('Flip X');
    expect(screen.getByText('Flip Y').textContent).toBe('Flip Y');
  });

  it('flip X checkbox reflects state', () => {
    setupStore({ spriteData: { ...baseSpriteData, flipX: true } });
    render(<SpriteInspector />);
    const checkboxes = screen.getAllByRole('checkbox');
    // find Flip X checkbox (first flip checkbox)
    const flipXCheckbox = checkboxes.find(
      (cb) => (cb as HTMLInputElement).checked
    ) as HTMLInputElement;
    expect(flipXCheckbox?.checked).toBe(true);
  });

  it('calls setSpriteData when Flip Y toggled', () => {
    setupStore();
    render(<SpriteInspector />);
    // Find Flip Y checkbox by surrounding label text
    const flipYLabel = screen.getByText('Flip Y').closest('label');
    const flipYCheckbox = flipYLabel?.querySelector('input[type="checkbox"]') as HTMLInputElement;
    fireEvent.click(flipYCheckbox);
    expect(mockSetSpriteData).toHaveBeenCalledWith(
      'entity-1',
      expect.objectContaining({ flipY: true })
    );
  });

  it('renders Custom Size checkbox', () => {
    setupStore();
    render(<SpriteInspector />);
    expect(screen.getByText('Custom Size').textContent).toBe('Custom Size');
  });

  it('does not show Width/Height inputs when customSize is null', () => {
    setupStore();
    render(<SpriteInspector />);
    expect(screen.queryByText('Width')).toBeNull();
    expect(screen.queryByText('Height')).toBeNull();
  });

  it('shows Width and Height inputs when customSize is set', () => {
    setupStore({
      spriteData: { ...baseSpriteData, customSize: [2, 3] as [number, number] },
    });
    render(<SpriteInspector />);
    expect(screen.getByText('Width').textContent).toBe('Width');
    expect(screen.getByText('Height').textContent).toBe('Height');
  });

  it('renders Sorting section', () => {
    setupStore();
    render(<SpriteInspector />);
    expect(screen.getByText('Sorting').textContent).toBe('Sorting');
  });

  it('renders Layer select with sorting layers', () => {
    setupStore();
    render(<SpriteInspector />);
    expect(screen.getByText('Background').textContent).toBe('Background');
    expect(screen.getByText('Default').textContent).toBe('Default');
    expect(screen.getByText('Foreground').textContent).toBe('Foreground');
  });

  it('calls setSpriteData when layer changed', () => {
    setupStore();
    render(<SpriteInspector />);
    const layer = screen.getByText('Background').closest('select');
    if (!layer) throw new Error('no layer select');
    fireEvent.change(layer, { target: { value: 'Background' } });
    expect(mockSetSpriteData).toHaveBeenCalledWith(
      'entity-1',
      expect.objectContaining({ sortingLayer: 'Background' })
    );
  });

  it('renders Anchor section', () => {
    setupStore();
    render(<SpriteInspector />);
    expect(screen.getByText('Anchor').textContent).toBe('Anchor');
  });

  it('renders 9 anchor buttons', () => {
    setupStore();
    render(<SpriteInspector />);
    // Each anchor button has a title attribute matching anchor name
    const anchorButtons = ['top_left', 'top_center', 'top_right',
      'middle_left', 'center', 'middle_right',
      'bottom_left', 'bottom_center', 'bottom_right'];
    for (const anchor of anchorButtons) {
      expect(screen.getByTitle(anchor)).toBeInTheDocument();
    }
  });

  it('calls setSpriteData with new anchor when anchor button clicked', () => {
    setupStore();
    render(<SpriteInspector />);
    fireEvent.click(screen.getByTitle('top_left'));
    expect(mockSetSpriteData).toHaveBeenCalledWith(
      'entity-1',
      expect.objectContaining({ anchor: 'top_left' })
    );
  });
});
