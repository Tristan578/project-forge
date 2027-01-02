/**
 * Tests for EditorLayout — desktop/compact rendering, tab navigation,
 * keyboard shortcuts, chat overlay, mobile banner.
 *
 * @vitest-environment jsdom
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@/test/utils/componentTestUtils';
import { EditorLayout } from '../EditorLayout';
import { startGameSounds, pauseGameSounds, stopGameSounds, disposeEditorGameSounds, resumeGameSounds } from '@/lib/audio/gameSounds';
vi.mock('@/lib/audio/gameSounds', () => ({ startGameSounds: vi.fn(), pauseGameSounds: vi.fn(), stopGameSounds: vi.fn(), disposeEditorGameSounds: vi.fn(), resumeGameSounds: vi.fn() }));
import { useChatStore } from '@/stores/chatStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { useEditorStore, getCommandDispatcher } from '@/stores/editorStore';
import { useGenerationStore } from '@/stores/generationStore';
import { startAutoSave } from '@/lib/storage/autoSave';
import { useResponsiveLayout } from '@/hooks/useResponsiveLayout';
import { useGenerationPolling } from '@/hooks/useGenerationPolling';

// TokenDepletedModal renders inside this layout and calls `useRouter`, which
// throws "invariant expected app router to be mounted" outside a real App
// Router tree. Only that one export is stubbed — everything else in the module
// stays real, so a component reaching for `usePathname` still gets the genuine
// article rather than silently undefined.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn(), refresh: vi.fn() }),
}));

vi.mock('@/stores/chatStore', () => ({
  useChatStore: Object.assign(vi.fn(() => ({})), {
    setState: vi.fn(),
  }),
}));

vi.mock('@/stores/workspaceStore', () => ({
  useWorkspaceStore: Object.assign(vi.fn(() => ({})), {
    getState: vi.fn(() => ({ openPanel: vi.fn() })),
  }),
}));

const audioModeSubscription = vi.hoisted(() => ({
  mode: 'edit' as 'edit' | 'play' | 'paused',
  listener: null as null | ((state: { engineMode: 'edit' | 'play' | 'paused' }, previous: { engineMode: 'edit' | 'play' | 'paused' }) => void),
}));

vi.mock('@/stores/editorStore', () => ({
  // `getState` (not just the hook) because the periodic-autosave ticker reads
  // the store imperatively from inside its callbacks.
  useEditorStore: Object.assign(vi.fn(() => ({})), { getState: vi.fn(() => ({})),
    subscribe: vi.fn((listener: NonNullable<typeof audioModeSubscription.listener>) => {
      audioModeSubscription.listener = listener;
      return () => { audioModeSubscription.listener = null; };
    }),
  }),
  getCommandDispatcher: vi.fn(() => null),
  setCommandDispatcher: vi.fn(),
}));

vi.mock('@/lib/storage/autoSave', () => ({
  startAutoSave: vi.fn(() => ({ stop: vi.fn() })),
}));

vi.mock('@/stores/generationStore', () => ({
  useGenerationStore: vi.fn(() => ({})),
}));

vi.mock('@/hooks/useResponsiveLayout', () => ({
  useResponsiveLayout: vi.fn(),
}));

vi.mock('@/hooks/useGenerationPolling', () => ({
  useGenerationPolling: vi.fn(),
}));

vi.mock('@clerk/nextjs', () => ({
  UserButton: () => <div data-testid="user-button">User</div>,
}));

// Mock all child components to isolate EditorLayout
vi.mock('../Sidebar', () => ({ Sidebar: () => <div data-testid="sidebar" data-editor-region="sidebar" tabIndex={-1}>Sidebar</div> }));
vi.mock('../CanvasArea', () => ({ CanvasArea: () => <div data-testid="canvas-area"><canvas data-editor-region="canvas" tabIndex={0}>Canvas</canvas></div> }));
vi.mock('../SceneHierarchy', () => ({ SceneHierarchy: () => <div data-testid="scene-hierarchy"><div data-editor-region="hierarchy" tabIndex={0}>Hierarchy</div></div> }));
vi.mock('../InspectorPanel', () => ({ InspectorPanel: () => <div data-testid="inspector">Inspector</div> }));
vi.mock('../ScriptEditorPanel', () => ({ ScriptEditorPanel: () => <div data-testid="script-editor">Script</div> }));
vi.mock('../UIBuilderPanel', () => ({ UIBuilderPanel: () => <div data-testid="ui-builder">UI</div> }));
vi.mock('../ShaderEditorPanel', () => ({ ShaderEditorPanel: () => null }));
vi.mock('../PlayControls', () => ({ PlayControls: () => <div data-testid="play-controls">Play</div> }));
vi.mock('../SceneToolbar', () => ({ SceneToolbar: () => <div data-testid="scene-toolbar">Toolbar</div> }));
vi.mock('../LayoutMenu', () => ({ LayoutMenu: () => <div data-testid="layout-menu">Layout</div> }));
vi.mock('../PanelsMenu', () => ({ PanelsMenu: () => <div data-testid="panels-menu">Panels</div> }));
vi.mock('../../settings/TokenBalance', () => ({ TokenBalance: () => <div data-testid="token-balance">Tokens</div> }));
vi.mock('../../chat/ChatPanel', () => ({ ChatPanel: () => <div data-testid="chat-panel">Chat</div> }));
vi.mock('../DrawerPanel', () => ({
  DrawerPanel: ({ children, open }: { children: React.ReactNode; open: boolean }) =>
    open ? <div data-testid="drawer-panel">{children}</div> : null,
}));
vi.mock('../MobileToolbar', () => ({
  MobileToolbar: ({ onToggleLeft, onToggleRight }: { onToggleLeft: () => void; onToggleRight: () => void }) => (
    <div data-testid="mobile-toolbar">
      <button data-testid="toggle-left" onClick={onToggleLeft}>Left</button>
      <button data-testid="toggle-right" onClick={onToggleRight}>Right</button>
    </div>
  ),
}));
vi.mock('../WelcomeModal', () => ({ WelcomeModal: () => null }));
vi.mock('../KeyboardShortcutsPanel', () => ({
  KeyboardShortcutsPanel: ({ open }: { open: boolean }) =>
    open ? <div data-testid="shortcuts-panel">Shortcuts</div> : null,
}));
vi.mock('../ShortcutCheatSheet', () => ({
  ShortcutCheatSheet: ({ open }: { open: boolean }) =>
    open ? <div data-testid="cheat-sheet">Cheat Sheet</div> : null,
}));
vi.mock('../FeedbackDialog', () => ({
  FeedbackDialog: ({ open }: { open: boolean }) =>
    open ? <div data-testid="feedback-dialog">Feedback</div> : null,
}));
vi.mock('../WorkspaceProvider', () => ({ WorkspaceProvider: () => <div data-testid="workspace-provider">Workspace</div> }));
vi.mock('../SceneTransitionOverlay', () => ({ SceneTransitionOverlay: () => null }));
vi.mock('../../game/DialogueOverlay', () => ({ DialogueOverlay: () => null }));
vi.mock('../TutorialOverlay', () => ({ TutorialOverlay: () => null }));
vi.mock('@/lib/storage/autoSave', () => ({
  startAutoSave: vi.fn(() => ({ stop: vi.fn() })),
  keepRecoveryCopy: vi.fn(),
}));
vi.mock('@/hooks/useCelebrations', () => ({
  useCelebrations: () => ({ activeCelebration: null, dismissCelebration: vi.fn(), triggerMilestone: vi.fn() }),
}));
vi.mock('../../ui/Celebration', () => ({ Celebration: () => null }));
vi.mock('../GenerationStatus', () => ({ GenerationStatus: () => <div data-testid="gen-status">Gen</div> }));
vi.mock('../HelpMenu', () => ({
  HelpMenu: ({ onOpenShortcuts, onOpenFeedback }: { onOpenShortcuts: () => void; onOpenFeedback: () => void }) => (
    <div data-testid="help-menu">
      <button data-testid="open-shortcuts" onClick={onOpenShortcuts}>Shortcuts</button>
      <button data-testid="open-feedback" onClick={onOpenFeedback}>Feedback</button>
    </div>
  ),
}));

const mockSetRightPanelTab = vi.fn();
const mockToggleChatOverlay = vi.fn();
const mockHydrateFromServer = vi.fn();
const mockSetChatOverlayOpen = vi.fn();

function setupStores(mode: 'desktop' | 'compact' = 'desktop', engineMode: 'edit' | 'play' | 'paused' = 'edit') {
  const previous = audioModeSubscription.mode;
  audioModeSubscription.mode = engineMode;
  audioModeSubscription.listener?.({ engineMode }, { engineMode: previous });
  vi.mocked(useResponsiveLayout).mockReturnValue({
    mode,
    isMobile: mode === 'compact',
    isTablet: false,
    isDesktop: mode === 'desktop',
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.mocked(useChatStore).mockImplementation((selector: any) => {
    const state = {
      rightPanelTab: 'inspector' as const,
      setRightPanelTab: mockSetRightPanelTab,
      hasUnreadMessages: false,
    };
    return selector(state);
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.mocked(useWorkspaceStore).mockImplementation((selector: any) => {
    const state = {
      chatOverlayOpen: false,
      setChatOverlayOpen: mockSetChatOverlayOpen,
      toggleChatOverlay: mockToggleChatOverlay,
    };
    return selector(state);
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.mocked(useEditorStore).mockImplementation((selector: any) => {
    const state = { sceneName: 'My Game', engineMode };
    return selector(state);
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.mocked(useGenerationStore).mockImplementation((selector: any) => {
    const state = { hydrateFromServer: mockHydrateFromServer };
    return selector(state);
  });
}

describe('EditorLayout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // ThemeAmbient (from @spawnforge/ui) calls window.matchMedia in a useEffect.
    // jsdom does not implement matchMedia — stub it to prevent unhandled errors.
    if (typeof window !== 'undefined' && !window.matchMedia) {
      Object.defineProperty(window, 'matchMedia', {
        writable: true,
        configurable: true,
        value: vi.fn().mockImplementation((query: string) => ({
          matches: false,
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(),
        })),
      });
    }
  });

  afterEach(() => {
    cleanup();
  });

  // ── Desktop layout ────────────────────────────────────────────────────

  it('owns audio for the whole editor session, not the responsive canvas, and disposes on exit', () => {
    setupStores('desktop', 'edit');
    const { rerender, unmount } = render(<EditorLayout />);
    expect(startGameSounds).not.toHaveBeenCalled();
    setupStores('desktop', 'play');
    // Mode notification captures authored state before any subsequent render.
    expect(startGameSounds).toHaveBeenCalledTimes(1);
    rerender(<EditorLayout />);
    expect(startGameSounds).toHaveBeenCalledTimes(1);
    setupStores('compact', 'play');
    rerender(<EditorLayout />);
    expect(startGameSounds).toHaveBeenCalledTimes(1);
    expect(disposeEditorGameSounds).not.toHaveBeenCalled();
    setupStores('compact', 'paused');
    rerender(<EditorLayout />);
    expect(pauseGameSounds).toHaveBeenCalledTimes(1);
    expect(stopGameSounds).not.toHaveBeenCalled();
    setupStores('compact', 'play');
    rerender(<EditorLayout />);
    expect(resumeGameSounds).toHaveBeenCalledTimes(1);
    expect(startGameSounds).toHaveBeenCalledTimes(1);
    setupStores('compact', 'edit');
    rerender(<EditorLayout />);
    expect(stopGameSounds).toHaveBeenCalledTimes(1);
    setupStores('compact', 'play');
    rerender(<EditorLayout />);
    expect(startGameSounds).toHaveBeenCalledTimes(2);
    unmount();
    expect(disposeEditorGameSounds).toHaveBeenCalledTimes(1);
    expect(audioModeSubscription.listener).toBeNull();
  });

  it('does not restart audio from a mode left in the singleton store when another editor mounts', () => {
    setupStores('desktop', 'play');
    const { rerender } = render(<EditorLayout />);
    expect(startGameSounds).not.toHaveBeenCalled();
    setupStores('desktop', 'edit');
    rerender(<EditorLayout />);
    setupStores('desktop', 'play');
    rerender(<EditorLayout />);
    expect(startGameSounds).toHaveBeenCalledTimes(1);
  });

  it('renders desktop layout with SpawnForge branding', () => {
    setupStores('desktop');
    render(<EditorLayout />);
    expect(screen.getByText('SpawnForge')).toBeInTheDocument();
  });

  it('renders scene name in top bar', () => {
    setupStores('desktop');
    render(<EditorLayout />);
    expect(screen.getByText('My Game')).toBeInTheDocument();
  });

  it('renders sidebar in desktop mode', () => {
    setupStores('desktop');
    render(<EditorLayout />);
    expect(screen.getByTestId('sidebar')).toBeInTheDocument();
  });

  it('renders workspace provider in desktop mode', () => {
    setupStores('desktop');
    render(<EditorLayout />);
    expect(screen.getByTestId('workspace-provider')).toBeInTheDocument();
  });

  it('renders play controls', () => {
    setupStores('desktop');
    render(<EditorLayout />);
    expect(screen.getByTestId('play-controls')).toBeInTheDocument();
  });

  it('renders generation status', () => {
    setupStores('desktop');
    render(<EditorLayout />);
    expect(screen.getByTestId('gen-status')).toBeInTheDocument();
  });

  it('calls useGenerationPolling hook', () => {
    setupStores('desktop');
    render(<EditorLayout />);
    expect(useGenerationPolling).toHaveBeenCalled();
  });

  it('calls hydrateFromServer on mount', () => {
    setupStores('desktop');
    render(<EditorLayout />);
    expect(mockHydrateFromServer).toHaveBeenCalled();
  });

  // ── Compact layout ────────────────────────────────────────────────────

  it('renders compact layout with canvas area', () => {
    setupStores('compact');
    render(<EditorLayout />);
    expect(screen.getByTestId('canvas-area')).toBeInTheDocument();
  });

  it('renders mobile toolbar in compact mode', () => {
    setupStores('compact');
    render(<EditorLayout />);
    expect(screen.getByTestId('mobile-toolbar')).toBeInTheDocument();
  });

  it('does not render sidebar in compact mode', () => {
    setupStores('compact');
    render(<EditorLayout />);
    expect(screen.queryByTestId('sidebar')).toBeNull();
  });

  it('opens left drawer on mobile toggle', () => {
    setupStores('compact');
    render(<EditorLayout />);
    fireEvent.click(screen.getByTestId('toggle-left'));
    expect(screen.getByTestId('scene-hierarchy')).toBeInTheDocument();
  });

  it('opens right drawer on mobile toggle', () => {
    setupStores('compact');
    render(<EditorLayout />);
    fireEvent.click(screen.getByTestId('toggle-right'));
    expect(screen.getByTestId('inspector')).toBeInTheDocument();
  });

  // ── Help menu ─────────────────────────────────────────────────────────

  it('opens keyboard shortcuts panel', async () => {
    setupStores('desktop');
    render(<EditorLayout />);
    fireEvent.click(screen.getByTestId('open-shortcuts'));
    expect(await screen.findByTestId('shortcuts-panel')).toBeInTheDocument();
  });

  it('opens feedback dialog', async () => {
    setupStores('desktop');
    render(<EditorLayout />);
    fireEvent.click(screen.getByTestId('open-feedback'));
    expect(await screen.findByTestId('feedback-dialog')).toBeInTheDocument();
  });

  // ── Global keyboard shortcuts ─────────────────────────────────────────

  it('Ctrl+K toggles chat overlay', () => {
    setupStores('desktop');
    render(<EditorLayout />);
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    });
    expect(mockToggleChatOverlay).toHaveBeenCalledOnce();
  });

  it('? key toggles cheat sheet', async () => {
    setupStores('desktop');
    render(<EditorLayout />);
    // Ensure no modal dialogs are open (handler checks [role="dialog"][aria-modal="true"])
    const existingModals = document.querySelectorAll('[role="dialog"][aria-modal="true"]');
    existingModals.forEach((d) => d.remove());
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
    });
    expect(await screen.findByTestId('cheat-sheet')).toBeInTheDocument();
  });

  // ── Right panel tabs ──────────────────────────────────────────────────

  it('renders tab list in compact mode right drawer', () => {
    setupStores('compact');
    render(<EditorLayout />);
    fireEvent.click(screen.getByTestId('toggle-right'));
    // Tabs should be visible (use role=tab to distinguish from panel content)
    expect(screen.getByRole('tab', { name: 'Inspector' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'AI Chat' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Script' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'UI' })).toBeInTheDocument();
  });

  it('switches right panel tab on click', () => {
    setupStores('compact');
    render(<EditorLayout />);
    fireEvent.click(screen.getByTestId('toggle-right'));
    fireEvent.click(screen.getByRole('tab', { name: 'AI Chat' }));
    expect(mockSetRightPanelTab).toHaveBeenCalledWith('chat');
  });

  // ── Tab ARIA attributes (PF-477) ────────────────────────────────────

  it('tabs have aria-selected matching active state', () => {
    setupStores('compact');
    render(<EditorLayout />);
    fireEvent.click(screen.getByTestId('toggle-right'));

    const inspectorTab = screen.getByRole('tab', { name: 'Inspector' });
    const chatTab = screen.getByRole('tab', { name: 'AI Chat' });
    const scriptTab = screen.getByRole('tab', { name: 'Script' });
    const uiTab = screen.getByRole('tab', { name: 'UI' });

    // Default tab is 'inspector'
    expect(inspectorTab.getAttribute('aria-selected')).toBe('true');
    expect(chatTab.getAttribute('aria-selected')).toBe('false');
    expect(scriptTab.getAttribute('aria-selected')).toBe('false');
    expect(uiTab.getAttribute('aria-selected')).toBe('false');
  });

  it('tabs have aria-controls linking to tabpanels', () => {
    setupStores('compact');
    render(<EditorLayout />);
    fireEvent.click(screen.getByTestId('toggle-right'));

    const inspectorTab = screen.getByRole('tab', { name: 'Inspector' });
    expect(inspectorTab.getAttribute('aria-controls')).toBe('tabpanel-inspector');
    expect(inspectorTab.id).toBe('tab-inspector');
  });

  it('tabpanel has role and aria-labelledby linking to tab', () => {
    setupStores('compact');
    render(<EditorLayout />);
    fireEvent.click(screen.getByTestId('toggle-right'));

    const panel = screen.getByRole('tabpanel');
    expect(panel.getAttribute('aria-labelledby')).toBe('tab-inspector');
    expect(panel.id).toBe('tabpanel-inspector');
  });

  it('tablist has aria-label', () => {
    setupStores('compact');
    render(<EditorLayout />);
    fireEvent.click(screen.getByTestId('toggle-right'));

    const tablist = screen.getByRole('tablist');
    expect(tablist.getAttribute('aria-label')).toBe('Right panel tabs');
  });

  it('arrow keys navigate between tabs', () => {
    setupStores('compact');
    render(<EditorLayout />);
    fireEvent.click(screen.getByTestId('toggle-right'));

    const tablist = screen.getByRole('tablist');
    // ArrowRight should switch from inspector to chat
    fireEvent.keyDown(tablist, { key: 'ArrowRight' });
    expect(mockSetRightPanelTab).toHaveBeenCalledWith('chat');

    // ArrowLeft should switch from inspector to behavior (wraps around to last tab)
    mockSetRightPanelTab.mockClear();
    fireEvent.keyDown(tablist, { key: 'ArrowLeft' });
    expect(mockSetRightPanelTab).toHaveBeenCalledWith('behavior');
  });

  // ── F6 region cycling (P0: keyboard navigation) ──────────────────────

  it('F6 cycles focus to the sidebar when no region is focused', () => {
    setupStores('desktop');
    render(<EditorLayout />);

    // The sidebar region exists in the desktop layout (direct child, not inside WorkspaceProvider)
    const sidebar = document.querySelector('[data-editor-region="sidebar"]');
    expect(sidebar).not.toBeNull();

    // Dispatch F6 from body (not inside any region)
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F6', bubbles: true }));
    });

    // Should focus the first region (sidebar)
    expect(document.activeElement).toBe(sidebar);
  });

  it('F6 is disabled in compact mode', () => {
    setupStores('compact');
    render(<EditorLayout />);

    const prevActive = document.activeElement;

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F6', bubbles: true }));
    });

    // Focus should not have moved
    expect(document.activeElement).toBe(prevActive);
  });

  /**
   * #10056. This ticker dispatches `export_scene` DIRECTLY instead of going
   * through the store's `saveScene`, so it does not inherit that action's
   * refusal and carries its own. Without it, the 30 s crash-recovery autosave
   * would keep writing the engine's empty scene into localStorage, the
   * IndexedDB cache and the sessionStorage panic backup after a rejected load —
   * i.e. it would overwrite the very snapshot a user would recover from.
   */
  describe('periodic autosave after a rejected scene load', () => {
    /** The trigger callback EditorLayout hands to `startAutoSave`. */
    function autoSaveTrigger(): () => void {
      const call = vi.mocked(startAutoSave).mock.calls[0];
      expect(call).toBeDefined();
      return call[1] as () => void;
    }

    afterEach(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.mocked(useEditorStore.getState).mockReturnValue({} as any);
    });

    it('does not ask the engine to export while a load stands rejected', () => {
      setupStores();
      render(<EditorLayout />);
      vi.mocked(useEditorStore.getState).mockReturnValue({
        sceneLoadError: { reason: 'This scene could not be opened: bad prefab data.', at: 1 },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any);

      autoSaveTrigger()();

      // The guard returns BEFORE the dispatcher is even looked up.
      expect(vi.mocked(getCommandDispatcher)).not.toHaveBeenCalled();
    });

    it('still asks the engine to export when no rejection stands', () => {
      setupStores();
      render(<EditorLayout />);
      vi.mocked(useEditorStore.getState).mockReturnValue({
        sceneLoadError: null,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any);

      autoSaveTrigger()();

      expect(vi.mocked(getCommandDispatcher)).toHaveBeenCalled();
    });
  });
});
