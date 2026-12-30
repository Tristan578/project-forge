/**
 * Render tests for AudioMixerPanel component.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@/test/utils/componentTestUtils';
import { AudioMixerPanel } from '../AudioMixerPanel';
import { useEditorStore } from '@/stores/editorStore';

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: vi.fn(() => ({})),
}));

vi.mock('lucide-react', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('lucide-react');
  return {
    ...actual,
    SlidersHorizontal: (props: Record<string, unknown>) => <span data-testid="sliders-icon" {...props} />,
    Plus: (props: Record<string, unknown>) => <span data-testid="plus-icon" {...props} />,
  };
});

describe('AudioMixerPanel', () => {
  const mockUpdateAudioBus = vi.fn();
  const mockSetBusEffects = vi.fn();
  const mockCreateAudioBus = vi.fn();

  let engineMode = 'edit';

  const defaultBuses = [
    { name: 'master', volume: 0.8, muted: false, soloed: false, effects: [] },
    { name: 'sfx', volume: 1.0, muted: false, soloed: false, effects: [] },
    { name: 'music', volume: 0.6, muted: true, soloed: false, effects: [] },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    engineMode = 'edit';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(useEditorStore).mockImplementation((selector: any) => {
      const state = {
        audioBuses: defaultBuses,
        updateAudioBus: mockUpdateAudioBus,
        setBusEffects: mockSetBusEffects,
        createAudioBus: mockCreateAudioBus,
        engineMode,
      };
      return selector(state);
    });
  });

  afterEach(() => {
    cleanup();
  });

  it.each([['edit', false], ['play', true], ['paused', true]])('says in %s mode whether Stop undoes a change (%s)', (mode, told) => {
    engineMode = mode;
    render(<AudioMixerPanel />);
    expect(screen.queryByText(/Stop puts the mixer back/) !== null).toBe(told);
  });

  it('renders the Audio Mixer header', () => {
    render(<AudioMixerPanel />);
    expect(screen.getByText('Audio Mixer').textContent).toBe('Audio Mixer');
  });

  it('renders mixer strips for each bus', () => {
    render(<AudioMixerPanel />);
    expect(screen.getByText('master').textContent).toBe('master');
    expect(screen.getByText('sfx').textContent).toBe('sfx');
    expect(screen.getByText('music').textContent).toBe('music');
  });

  it('renders volume sliders with aria-labels', () => {
    render(<AudioMixerPanel />);
    expect(screen.getByRole('slider', { name: /master volume/i })).not.toBeNull();
    expect(screen.getByRole('slider', { name: /sfx volume/i })).not.toBeNull();
    expect(screen.getByRole('slider', { name: /music volume/i })).not.toBeNull();
  });

  it('renders mute buttons with aria-label and aria-pressed', () => {
    render(<AudioMixerPanel />);
    const muteButtons = screen.getAllByRole('button', { name: /^Mute /i });
    expect(muteButtons.length).toBe(3);

    // music bus is muted
    const musicMute = screen.getByRole('button', { name: /Mute music/i });
    expect(musicMute.getAttribute('aria-pressed')).toBe('true');

    // master is not muted
    const masterMute = screen.getByRole('button', { name: /Mute master/i });
    expect(masterMute.getAttribute('aria-pressed')).toBe('false');
  });

  it('renders solo buttons for non-master buses', () => {
    render(<AudioMixerPanel />);
    const soloButtons = screen.getAllByRole('button', { name: /^Solo /i });
    // Solo should appear for sfx and music, not master
    expect(soloButtons.length).toBe(2);
    expect(screen.getByRole('button', { name: /Solo sfx/i })).not.toBeNull();
    expect(screen.getByRole('button', { name: /Solo music/i })).not.toBeNull();
  });

  it('displays volume percentage', () => {
    render(<AudioMixerPanel />);
    expect(screen.getByText('80%').textContent).toBe('80%'); // master 0.8
    expect(screen.getByText('100%').textContent).toBe('100%'); // sfx 1.0
    expect(screen.getByText('60%').textContent).toBe('60%'); // music 0.6
  });

  it('renders Add Bus button', () => {
    render(<AudioMixerPanel />);
    expect(screen.getByText('Add Bus').textContent).toBe('Add Bus');
  });

  it('shows add bus dialog when Add Bus is clicked', () => {
    render(<AudioMixerPanel />);
    fireEvent.click(screen.getByText('Add Bus'));
    expect(screen.getByRole('textbox', { name: /new bus name/i })).not.toBeNull();
    expect(screen.getByText('Create').textContent).toBe('Create');
    expect(screen.getByText('Cancel').textContent).toBe('Cancel');
  });

  it('creates a new bus when form is submitted', () => {
    render(<AudioMixerPanel />);
    fireEvent.click(screen.getByText('Add Bus'));

    const input = screen.getByRole('textbox', { name: /new bus name/i });
    fireEvent.change(input, { target: { value: 'ambient' } });
    fireEvent.click(screen.getByText('Create'));

    expect(mockCreateAudioBus).toHaveBeenCalledWith('ambient', 1.0);
  });

  it('keeps the dialog open and says why when the name is taken', () => {
    render(<AudioMixerPanel />);
    fireEvent.click(screen.getByText('Add Bus'));
    const input = screen.getByRole('textbox', { name: /new bus name/i });
    fireEvent.change(input, { target: { value: ' music ' } });
    fireEvent.click(screen.getByText('Create'));
    expect(screen.getByRole('alert').textContent).toBe('There is already a bus with this name.');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(mockCreateAudioBus).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: 'music 2' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByText('Create'));
    expect(mockCreateAudioBus).toHaveBeenCalledWith('music 2', 1.0);
  });

  it('does not create bus with empty name', () => {
    render(<AudioMixerPanel />);
    fireEvent.click(screen.getByText('Add Bus'));
    fireEvent.click(screen.getByText('Create'));

    expect(mockCreateAudioBus).not.toHaveBeenCalled();
  });

  it('hides add bus dialog when Cancel is clicked', () => {
    render(<AudioMixerPanel />);
    fireEvent.click(screen.getByText('Add Bus'));
    expect(screen.getByRole('textbox', { name: /new bus name/i })).not.toBeNull();

    fireEvent.click(screen.getByText('Cancel'));
    expect(screen.queryByRole('textbox', { name: /new bus name/i })).toBeNull();
  });

  it('renders with empty bus list', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(useEditorStore).mockImplementation((selector: any) => {
      const state = {
        audioBuses: [],
        updateAudioBus: mockUpdateAudioBus,
        setBusEffects: mockSetBusEffects,
        createAudioBus: mockCreateAudioBus,
        engineMode,
      };
      return selector(state);
    });

    render(<AudioMixerPanel />);
    expect(screen.getByText('Audio Mixer').textContent).toBe('Audio Mixer');
    expect(screen.queryAllByRole('slider')).toHaveLength(0);
  });
});
