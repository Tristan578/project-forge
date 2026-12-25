/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@/test/utils/componentTestUtils';
import { CanvasArea } from '../CanvasArea';

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: vi.fn(() => ({})),
}));

vi.mock('@/stores/chatStore', () => ({
  useChatStore: vi.fn((selector: (s: unknown) => unknown) => selector({
    rightPanelTab: 'chat',
  })),
}));

vi.mock('@/hooks/useViewport', () => ({
  useViewport: vi.fn(() => ({
    dimensions: { width: 1280, height: 720, dpr: 1, breakpoint: 'laptop' },
    isReady: false,
    error: null,
    sendCommand: vi.fn(),
  })),
}));

vi.mock('@/hooks/useEngineEvents', () => ({
  useEngineEvents: vi.fn(),
}));

vi.mock('@/lib/scripting/useScriptRunner', () => ({
  useScriptRunner: vi.fn(),
  // Preserve the module's other export so any indirect consumer keeps its shape.
  getScriptCollisionCallback: vi.fn(),
}));

vi.mock('@/hooks/usePointerLock', () => ({
  usePointerLock: vi.fn(),
}));

const mockHandleCommand = vi.fn();
vi.mock('@/hooks/useEngine', () => ({
  getWasmModule: vi.fn(() => ({ handle_command: mockHandleCommand })),
  getActiveEngineBackend: vi.fn(() => 'webgl2'),
  setPreferredBackend: vi.fn(),
}));

vi.mock('../InitOverlay', () => ({
  InitOverlay: () => null,
}));

vi.mock('../OnboardingChecklist', () => ({ OnboardingChecklist: () => <p>getting started</p> }));
vi.mock('../PerformanceProfiler', () => ({ PerformanceProfiler: () => null }));
vi.mock('../StartHint', () => ({ StartHint: () => <p>start here</p> }));
vi.mock('../SimpleScore', () => ({ SimpleScore: () => <p>score</p> }));
vi.mock('@/lib/gameParts/startAgain', () => ({ notePlayStarted: vi.fn(), notePlayStopped: vi.fn() }));
vi.mock('@/lib/audio/gameSounds', () => ({ startGameSounds: vi.fn(), stopGameSounds: vi.fn() }));

vi.mock('../NoWayToWinNote', () => ({
  NoWayToWinNote: () => <p>no way to win</p>,
}));

vi.mock('../ViewPresetButtons', () => ({
  ViewPresetButtons: () => null,
}));

vi.mock('../ui-builder/UICanvasOverlay', () => ({
  UICanvasOverlay: () => null,
}));

vi.mock('../ui-builder/UIRuntimeRenderer', () => ({
  UIRuntimeRenderer: () => null,
}));

import { useEditorStore } from '@/stores/editorStore';
import { useViewport } from '@/hooks/useViewport';
import { startGameSounds, stopGameSounds } from '@/lib/audio/gameSounds';
import { useScriptRunner } from '@/lib/scripting/useScriptRunner';
import { useRenderErrorStore } from '@/stores/renderErrorStore';

function mockEditorStore(overrides: Record<string, unknown> = {}) {
  const state: Record<string, unknown> = {
    hudElements: [],
    engineMode: 'edit',
    gameWon: false,
    selectedIds: new Set(['entity-1']),
    primaryId: 'entity-1',
    ...overrides,
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.mocked(useEditorStore).mockImplementation((selector: any) => selector(state));
  // Mock getState for imperative access (used in Delete/Duplicate handlers)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (useEditorStore as any).getState = () => state;
}

describe('CanvasArea', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  it('renders a canvas element', () => {
    mockEditorStore();
    const { container } = render(<CanvasArea />);
    const canvas = container.querySelector('canvas');
    expect(canvas).toBeInTheDocument();
    expect(canvas?.id).toBe('game-canvas');
  });

  it('mounts useScriptRunner so user entity scripts run in Play mode (#8751)', () => {
    // The per-frame play-tick callback that drives user entity scripts is
    // registered only while useScriptRunner is mounted. If CanvasArea never
    // mounts it, pressing Play renders the scene but executes none of the
    // user's scripts — the core journey silently breaks at the Play step. The
    // hook self-gates on engineMode==='play', so an unconditional mount in the
    // editor canvas is safe (it no-ops in Edit mode).
    mockEditorStore();
    render(<CanvasArea />);
    expect(useScriptRunner).toHaveBeenCalledWith({
      wasmModule: { handle_command: mockHandleCommand },
    });
    // Exactly once — the play-tick callback must be registered a single time.
    // CanvasArea is rendered once in the editor (mutually-exclusive compact and
    // desktop layout branches), so a second call would signal an accidental
    // double-mount and double registration.
    expect(useScriptRunner).toHaveBeenCalledTimes(1);
  });

  // #8887: the render-error notice must be mounted over the viewport, or a
  // stopped viewport is back to freezing with no explanation.
  it('starts the sounds of the game with Play, and ends them with Stop (#10673)', () => {
    mockEditorStore();
    const { rerender } = render(<CanvasArea />);
    expect(startGameSounds).not.toHaveBeenCalled();

    mockEditorStore({ engineMode: 'play' });
    rerender(<CanvasArea />);
    expect(startGameSounds).toHaveBeenCalledTimes(1);

    vi.mocked(stopGameSounds).mockClear();
    mockEditorStore({ engineMode: 'paused' });
    rerender(<CanvasArea />);
    expect(stopGameSounds).not.toHaveBeenCalled();
    mockEditorStore({ engineMode: 'edit' });
    rerender(<CanvasArea />);
    expect(stopGameSounds).toHaveBeenCalledTimes(1);
  });

  it('shows the render-error notice over the viewport when the engine reports one', () => {
    mockEditorStore();
    useRenderErrorStore.getState().reset();
    useRenderErrorStore.getState().report({ errorClass: 'deviceLost', outcome: 'stopped', detail: '', occurrence: 1 });
    const { getByRole } = render(<CanvasArea />);
    expect(getByRole('heading', { name: 'The connection to the graphics card was lost' })).toBeInTheDocument();
    useRenderErrorStore.getState().reset();
  });

  it('does not show dimension indicator when not ready', () => {
    mockEditorStore();
    const { container } = render(<CanvasArea />);
    expect(container.textContent).not.toContain('1280');
  });

  // -- ARIA attributes (#8252) --

  it('canvas has tabIndex=-1 when not ready', () => {
    mockEditorStore();
    const { container } = render(<CanvasArea />);
    const canvas = container.querySelector('canvas');
    expect(canvas?.tabIndex).toBe(-1);
  });

  it('canvas has tabIndex=0 when ready', () => {
    vi.mocked(useViewport).mockReturnValue({
      dimensions: { width: 1280, height: 720, dpr: 1, breakpoint: 'laptop' },
      isReady: true,
      error: null,
      sendCommand: vi.fn(),
    });
    mockEditorStore();
    const { container } = render(<CanvasArea />);
    const canvas = container.querySelector('canvas');
    expect(canvas?.tabIndex).toBe(0);
  });

  it('canvas has role="application"', () => {
    mockEditorStore();
    const { container } = render(<CanvasArea />);
    const canvas = container.querySelector('canvas');
    expect(canvas?.getAttribute('role')).toBe('application');
  });

  it('canvas has descriptive aria-label', () => {
    mockEditorStore();
    const { container } = render(<CanvasArea />);
    const canvas = container.querySelector('canvas');
    expect(canvas?.getAttribute('aria-label')).toContain('3D viewport');
  });

  // -- Keyboard shortcuts (#8253) --

  it('W key dispatches set_gizmo_mode translate', () => {
    mockEditorStore();
    const { container } = render(<CanvasArea />);
    const canvas = container.querySelector('canvas')!;
    fireEvent.keyDown(canvas, { key: 'w' });
    expect(mockHandleCommand).toHaveBeenCalledWith('set_gizmo_mode', { mode: 'translate' });
  });

  it('E key dispatches set_gizmo_mode rotate', () => {
    mockEditorStore();
    const { container } = render(<CanvasArea />);
    const canvas = container.querySelector('canvas')!;
    fireEvent.keyDown(canvas, { key: 'e' });
    expect(mockHandleCommand).toHaveBeenCalledWith('set_gizmo_mode', { mode: 'rotate' });
  });

  it('R key dispatches set_gizmo_mode scale', () => {
    mockEditorStore();
    const { container } = render(<CanvasArea />);
    const canvas = container.querySelector('canvas')!;
    fireEvent.keyDown(canvas, { key: 'r' });
    expect(mockHandleCommand).toHaveBeenCalledWith('set_gizmo_mode', { mode: 'scale' });
  });

  it('Delete key dispatches delete_entities', () => {
    mockEditorStore();
    const { container } = render(<CanvasArea />);
    const canvas = container.querySelector('canvas')!;
    fireEvent.keyDown(canvas, { key: 'Delete' });
    expect(mockHandleCommand).toHaveBeenCalledWith('delete_entities', { entityIds: ['entity-1'] });
  });

  it('Ctrl+D dispatches duplicate_entity with primaryId', () => {
    mockEditorStore();
    const { container } = render(<CanvasArea />);
    const canvas = container.querySelector('canvas')!;
    fireEvent.keyDown(canvas, { key: 'd', ctrlKey: true });
    expect(mockHandleCommand).toHaveBeenCalledWith('duplicate_entity', { entityId: 'entity-1' });
  });

  it('Ctrl+D does nothing when no primaryId', () => {
    mockEditorStore({ primaryId: null });
    const { container } = render(<CanvasArea />);
    const canvas = container.querySelector('canvas')!;
    fireEvent.keyDown(canvas, { key: 'd', ctrlKey: true });
    expect(mockHandleCommand).not.toHaveBeenCalledWith('duplicate_entity', expect.anything());
  });

  it('Ctrl+Z dispatches undo', () => {
    mockEditorStore();
    const { container } = render(<CanvasArea />);
    const canvas = container.querySelector('canvas')!;
    fireEvent.keyDown(canvas, { key: 'z', ctrlKey: true });
    expect(mockHandleCommand).toHaveBeenCalledWith('undo', {});
  });

  it('Ctrl+Shift+Z dispatches redo', () => {
    mockEditorStore();
    const { container } = render(<CanvasArea />);
    const canvas = container.querySelector('canvas')!;
    fireEvent.keyDown(canvas, { key: 'z', ctrlKey: true, shiftKey: true });
    expect(mockHandleCommand).toHaveBeenCalledWith('redo', {});
  });

  it('F key dispatches focus_camera with primaryId', () => {
    mockEditorStore();
    const { container } = render(<CanvasArea />);
    const canvas = container.querySelector('canvas')!;
    fireEvent.keyDown(canvas, { key: 'f' });
    expect(mockHandleCommand).toHaveBeenCalledWith('focus_camera', { entityId: 'entity-1' });
  });

  it('F key does nothing when no primaryId', () => {
    mockEditorStore({ primaryId: null });
    const { container } = render(<CanvasArea />);
    const canvas = container.querySelector('canvas')!;
    fireEvent.keyDown(canvas, { key: 'f' });
    expect(mockHandleCommand).not.toHaveBeenCalledWith('focus_camera', expect.anything());
  });

  it('Escape dispatches clear_selection in edit mode', () => {
    mockEditorStore();
    const { container } = render(<CanvasArea />);
    const canvas = container.querySelector('canvas')!;
    fireEvent.keyDown(canvas, { key: 'Escape' });
    expect(mockHandleCommand).toHaveBeenCalledWith('clear_selection', {});
  });

  it('Escape in play mode dispatches stop', () => {
    mockEditorStore({ engineMode: 'play' });
    const { container } = render(<CanvasArea />);
    const canvas = container.querySelector('canvas')!;
    fireEvent.keyDown(canvas, { key: 'Escape' });
    expect(mockHandleCommand).toHaveBeenCalledWith('stop', {});
  });

  it('keyboard shortcuts are no-op in play mode (except Escape)', () => {
    mockEditorStore({ engineMode: 'play' });
    const { container } = render(<CanvasArea />);
    const canvas = container.querySelector('canvas')!;
    fireEvent.keyDown(canvas, { key: 'w' });
    fireEvent.keyDown(canvas, { key: 'Delete' });
    // Only Escape should work in play mode
    expect(mockHandleCommand).not.toHaveBeenCalledWith('set_gizmo_mode', expect.anything());
    expect(mockHandleCommand).not.toHaveBeenCalledWith('delete_entities', expect.anything());
  });

  // Regression: Sentry bug — paused mode must also block edit shortcuts
  it('keyboard shortcuts are no-op in paused mode (except Escape)', () => {
    mockEditorStore({ engineMode: 'paused' });
    const { container } = render(<CanvasArea />);
    const canvas = container.querySelector('canvas')!;
    fireEvent.keyDown(canvas, { key: 'w' });
    fireEvent.keyDown(canvas, { key: 'Delete' });
    fireEvent.keyDown(canvas, { key: 'f' });
    expect(mockHandleCommand).not.toHaveBeenCalledWith('set_gizmo_mode', expect.anything());
    expect(mockHandleCommand).not.toHaveBeenCalledWith('delete_entities', expect.anything());
    expect(mockHandleCommand).not.toHaveBeenCalledWith('focus_camera', expect.anything());
  });

  // Regression: Sentry #8338 — Arrow Up/Down pitch signs were inverted relative
  // to mouse-drag convention in bevy_panorbit_camera. Mouse drag up (screen-Y
  // negative) tilts the view up, corresponding to a NEGATIVE pitch delta.
  // Arrow Up must match mouse drag up → negative pitch.
  it('ArrowUp dispatches orbit_camera with NEGATIVE deltaPitch (tilts view up)', () => {
    mockEditorStore();
    const { container } = render(<CanvasArea />);
    const canvas = container.querySelector('canvas')!;
    fireEvent.keyDown(canvas, { key: 'ArrowUp' });
    const call = mockHandleCommand.mock.calls.find(([cmd]) => cmd === 'orbit_camera');
    expect(call).toBeDefined();
    const payload = call![1] as { deltaPitch: number };
    expect(payload.deltaPitch).toBeLessThan(0);
  });

  it('ArrowDown dispatches orbit_camera with POSITIVE deltaPitch (tilts view down)', () => {
    mockEditorStore();
    const { container } = render(<CanvasArea />);
    const canvas = container.querySelector('canvas')!;
    fireEvent.keyDown(canvas, { key: 'ArrowDown' });
    const call = mockHandleCommand.mock.calls.find(([cmd]) => cmd === 'orbit_camera');
    expect(call).toBeDefined();
    const payload = call![1] as { deltaPitch: number };
    expect(payload.deltaPitch).toBeGreaterThan(0);
  });

  it('Escape in paused mode dispatches stop', () => {
    mockEditorStore({ engineMode: 'paused' });
    const { container } = render(<CanvasArea />);
    const canvas = container.querySelector('canvas')!;
    fireEvent.keyDown(canvas, { key: 'Escape' });
    expect(mockHandleCommand).toHaveBeenCalledWith('stop', {});
  });

  // -- Win overlay (#8764) — the visible "you won" surface for the core journey --

  it('shows the "You Win!" overlay in play mode when gameWon is true', () => {
    mockEditorStore({ engineMode: 'play', gameWon: true });
    const { container } = render(<CanvasArea />);
    const overlay = container.querySelector('[role="status"]');
    expect(overlay).not.toBeNull();
    // Announced politely (a win is a status update, not an interrupting alert).
    expect(overlay?.getAttribute('aria-live')).toBe('polite');
    // Must not capture clicks/keys so Esc-to-return still reaches the canvas.
    expect(overlay?.className).toContain('pointer-events-none');
    expect(container.textContent).toContain('You Win!');
    expect(container.textContent).toContain('Press Esc to return to the editor');
  });

  it('does not show the win overlay in play mode when gameWon is false', () => {
    mockEditorStore({ engineMode: 'play', gameWon: false });
    const { container } = render(<CanvasArea />);
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.textContent).not.toContain('You Win!');
  });

  it('does not show the win overlay in edit mode even if gameWon is true (no flash on edit)', () => {
    // gameWon is reset to false on play()/stop(), but guard on engineMode too so
    // a stale flag can never paint the win banner over the editor.
    mockEditorStore({ engineMode: 'edit', gameWon: true });
    const { container } = render(<CanvasArea />);
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.textContent).not.toContain('You Win!');
  });

  it('shows the win overlay in paused mode when gameWon is true', () => {
    // The win can land on the frame play is auto-paused; the overlay gates on
    // engineMode !== 'edit', so paused must still surface it.
    mockEditorStore({ engineMode: 'paused', gameWon: true });
    const { container } = render(<CanvasArea />);
    expect(container.querySelector('[role="status"]')).not.toBeNull();
    expect(container.textContent).toContain('You Win!');
  });

  it('shows the note about winning only while such a game runs', () => {
    for (const [engineMode, noWayToWin, shown] of [['play', true, 1], ['play', false, 0], ['edit', true, 0]] as const) {
      mockEditorStore({ engineMode, noWayToWin });
      const { queryAllByText, unmount } = render(<CanvasArea />);
      expect(queryAllByText('no way to win')).toHaveLength(shown);
      unmount();
    }
  });

  it('helps while editing, and gives the view to the game in Play (#10667, #10674)', () => {
    vi.mocked(useViewport).mockReturnValue({ ...vi.mocked(useViewport)('x'), isReady: true });
    mockEditorStore();
    const { queryByText, rerender } = render(<CanvasArea />);
    expect(queryByText('getting started')).toBeInTheDocument();
    expect(queryByText('start here')).toBeInTheDocument();
    expect(queryByText('score')).toBeNull();

    mockEditorStore({ engineMode: 'play' });
    rerender(<CanvasArea />);
    expect(queryByText('getting started')).toBeNull();
    expect(queryByText('start here')).toBeNull();
    expect(queryByText('score')).toBeInTheDocument();
    expect(startGameSounds).toHaveBeenCalledTimes(1);

    vi.mocked(stopGameSounds).mockClear();
    mockEditorStore({ engineMode: 'edit' });
    rerender(<CanvasArea />);
    expect(stopGameSounds).toHaveBeenCalledTimes(1);
  });

  describe('keys in Play (#10668)', () => {
    const play = (before: HTMLElement, engineMode = 'play') => {
      document.body.append(before);
      mockEditorStore();
      const { container, rerender } = render(<CanvasArea />);
      const canvas = container.querySelector('canvas')!;
      canvas.tabIndex = 0;
      before.focus();
      mockEditorStore({ engineMode });
      rerender(<CanvasArea />);
      const focused = document.activeElement;
      before.remove();
      return { canvas, focused };
    };

    it('work at once: the view takes the focus from the Play button', () => {
      const { canvas, focused } = play(document.createElement('button'));
      expect(focused).toBe(canvas);
    });

    it('do not interrupt someone who is typing', () => {
      const chat = document.createElement('textarea');
      expect(play(chat).focused).toBe(chat);
    });

    it('leave the focus alone when the game is paused', () => {
      const button = document.createElement('button');
      expect(play(button, 'paused').focused).toBe(button);
    });
  });
});
