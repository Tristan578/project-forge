/**
 * Render tests for OnboardingChecklist component.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@/test/utils/componentTestUtils';
import { OnboardingChecklist } from '../OnboardingChecklist';
import { useOnboardingStore } from '@/stores/onboardingStore';
import { useEditorStore as _useEditorStore } from '@/stores/editorStore';
import { useChatStore } from '@/stores/chatStore';

vi.mock('@/stores/onboardingStore', () => ({
  useOnboardingStore: vi.fn(() => ({})),
}));

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: Object.assign(vi.fn(() => ({})), {
    getState: vi.fn(() => ({})),
    subscribe: vi.fn(() => vi.fn()), // returns unsubscribe function
  }),
}));

vi.mock('@/stores/chatStore', () => ({
  useChatStore: {
    getState: vi.fn(() => ({ messages: [] })),
  },
}));

vi.mock('lucide-react', () => ({
  CheckCircle2: (props: Record<string, unknown>) => <span data-testid="check-circle" {...props} />,
  Circle: (props: Record<string, unknown>) => <span data-testid="circle" {...props} />,
  ChevronDown: (props: Record<string, unknown>) => <span data-testid="chevron-down" {...props} />,
  ChevronUp: (props: Record<string, unknown>) => <span data-testid="chevron-up" {...props} />,
  X: (props: Record<string, unknown>) => <span data-testid="x-icon" {...props} />,
  Trophy: (props: Record<string, unknown>) => <span data-testid="trophy-icon" {...props} />,
}));

/** The list is closed at first. */
function renderOpen() {
  const view = render(<OnboardingChecklist />);
  const expand = screen.queryByTitle('Expand');
  if (expand) fireEvent.click(expand);
  return view;
}

describe('OnboardingChecklist', () => {
  /** Render it opened, as after a click on its arrow. */
  function renderOpen() {
    const view = render(<OnboardingChecklist />);
    fireEvent.click(screen.getByTitle('Expand'));
    return view;
  }

  function setupStore(tutorialCompleted: Record<string, boolean> = {}) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    vi.mocked(useOnboardingStore).mockImplementation((selector: any) => {
      const state = { tutorialCompleted };
      return typeof selector === 'function' ? selector(state) : state;
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    // clearAllMocks keeps implementations, so restore the defaults a test may
    // have replaced.
    vi.mocked(useChatStore.getState).mockImplementation(() => ({ messages: [] }) as never);
    vi.mocked(_useEditorStore.getState).mockImplementation(() => ({}) as never);
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it('returns null when dismissed (localStorage)', () => {
    localStorage.setItem('forge-checklist-dismissed', '1');
    setupStore();
    const { container } = renderOpen();
    expect(container.firstChild).toBeNull();
  });

  it('renders "Getting Started" heading when not dismissed', () => {
    setupStore();
    renderOpen();
    expect(screen.getByText('Getting Started')).toBeInTheDocument();
  });

  it('renders Progress label', () => {
    setupStore();
    renderOpen();
    expect(screen.getByText('Progress')).toBeInTheDocument();
  });

  it('renders Basics section', () => {
    setupStore();
    renderOpen();
    expect(screen.getByText('Basics')).toBeInTheDocument();
  });

  it('starts with a first game, and asks only for what a beginner can see (#10667)', () => {
    setupStore();
    renderOpen();
    const titles = ['Add a player', 'Add a coin or a goal', 'Press Play', 'Win your game'];
    for (const title of titles) expect(screen.getByText(title)).toBeInTheDocument();
    expect(screen.queryByText(/physics|script|entity/i)).toBeNull();
    expect(screen.queryByText('Locked')).toBeNull();
  });

  // #10171: finishing a hands-on tutorial means the user has onboarded and the
  // checklist dismisses itself for good. The highlight-only capabilities tour
  // teaches nothing hands-on, so finishing it must leave the checklist alone.
  describe('auto-dismiss when a tutorial completes', () => {
    it('stays visible and writes nothing when the capabilities tour completes', () => {
      setupStore({});
      const { rerender } = renderOpen();

      setupStore({ capabilities: true });
      rerender(<OnboardingChecklist />);

      expect(screen.getByText('Getting Started')).toBeInTheDocument();
      expect(localStorage.getItem('forge-checklist-dismissed')).toBeNull();
    });

    it('still dismisses itself for good when first-scene completes', () => {
      setupStore({});
      const { rerender, container } = renderOpen();

      setupStore({ 'first-scene': true });
      rerender(<OnboardingChecklist />);

      expect(container.firstChild).toBeNull();
      expect(localStorage.getItem('forge-checklist-dismissed')).toBe('1');
    });

    it('dismisses when a hands-on tutorial completes after the tour already did', () => {
      setupStore({ capabilities: true });
      const { rerender, container } = renderOpen();
      expect(screen.getByText('Getting Started')).toBeInTheDocument();

      setupStore({ capabilities: true, 'physics-playground': true });
      rerender(<OnboardingChecklist />);

      expect(container.firstChild).toBeNull();
    });
  });

  it('dismisses checklist when X button is clicked', () => {
    setupStore();
    renderOpen();
    fireEvent.click(screen.getByTestId('x-icon').closest('button')!);
    expect(screen.queryByText('Getting Started')).toBeNull();
  });

  it('stores dismiss in localStorage', () => {
    setupStore();
    renderOpen();
    fireEvent.click(screen.getByTestId('x-icon').closest('button')!);
    expect(localStorage.getItem('forge-checklist-dismissed')).toBe('1');
  });

  it('is closed at first, so that it covers little of the view (#10805)', () => {
    setupStore();
    renderOpen();
    fireEvent.click(screen.getByTitle('Collapse'));
    expect(screen.queryByText('Progress')).toBeNull();
  });

  it('is closed at first, and opens and closes with the arrow', () => {
    setupStore();
    render(<OnboardingChecklist />);
    expect(screen.queryByText('Progress')).toBeNull();
    fireEvent.click(screen.getByTitle('Expand'));
    expect(screen.getByText('Progress')).toBeInTheDocument();
  });

  it('shows task count as 0/13 by default', () => {
    setupStore();
    renderOpen();
    expect(screen.getByText('0 / 13')).toBeInTheDocument();
  });

  // Every test above renders against a store whose `subscribe` captures the
  // listener and never calls it, so no `checkCompletion` predicate had ever
  // run. That is the half of this component that reads editor state — the half
  // where a rename of a store field turns a checklist item into a thrown
  // TypeError that unmounts the panel.
  describe('task completion', () => {
    /** Push a state snapshot through the subscription the component registers. */
    function emitState(over: Record<string, unknown> = {}) {
      const subscribe = vi.mocked(_useEditorStore.subscribe);
      const listener = subscribe.mock.calls.at(-1)?.[0] as (s: unknown) => void;
      expect(listener).toBeDefined();

      act(() => {
        listener({
          allGameComponents: {},
          cloudSaveStatus: 'idle',
          particleEnabled: false,
          entityAudio: {},
          hudElements: [],
          primaryAnimationClip: null,
          projectId: null,
          orchestratorStatus: 'idle',
          ...over,
        });
      });
    }

    it('completes the audio task when any entity carries audio', () => {
      // The store holds a map of entity → AudioData now, not one component, so
      // the predicate has to count the map rather than read a single field.
      setupStore();
      renderOpen();

      emitState({ entityAudio: { 'ent-1': { assetId: 'asset-1' } } });

      expect(screen.getByText('1 / 13')).toBeInTheDocument();
    });

    it('leaves the audio task incomplete when no entity carries audio', () => {
      setupStore();
      renderOpen();

      emitState({ entityAudio: {} });

      expect(screen.getByText('0 / 13')).toBeInTheDocument();
    });

    it('survives a snapshot with no entityAudio at all', () => {
      // A checklist item must never be able to take down the panel that renders
      // it: `Object.keys(undefined)` throws, and this predicate runs against
      // whatever snapshot the subscription hands it.
      setupStore();
      renderOpen();

      expect(() => emitState({ entityAudio: undefined })).not.toThrow();
      expect(screen.getByText('0 / 13')).toBeInTheDocument();
    });

    it.each(['FIRST_PLAY', 'FIRST_WIN'])('keeps %s ticked after the game has stopped', (milestone) => {
      localStorage.setItem('spawnforge-celebrated-milestones', JSON.stringify([milestone]));
      setupStore();
      renderOpen();
      emitState();
      expect(screen.getByText('1 / 13')).toBeInTheDocument();
    });

    it('counts several completed tasks together', () => {
      setupStore();
      renderOpen();

      emitState({
        allGameComponents: { hero: [{ type: 'characterController' }], gold: [{ type: 'collectible' }] },
        entityAudio: { 'ent-1': { assetId: 'asset-1' } },
      });

      expect(screen.getByText('3 / 13')).toBeInTheDocument();
    });

    // #10170: the first AI-built game. Completion is rebuilt from each snapshot,
    // so the status alone would untick the task when the next run starts; the
    // FIRST_AI_GENERATION record (written by useCelebrations) keeps it ticked.
    describe('"Let the AI build a game"', () => {
      const recordFirstAiGeneration = () =>
        localStorage.setItem(
          'spawnforge-celebrated-milestones',
          JSON.stringify(['FIRST_AI_GENERATION']),
        );

      it('ticks when a run completes', () => {
        setupStore();
        renderOpen();

        emitState({ orchestratorStatus: 'completed' });

        expect(screen.getByText('1 / 13')).toBeInTheDocument();
      });

      it.each([['failed'], ['cancelled'], ['executing']])(
        'stays unticked when the run is %s',
        (status) => {
          setupStore();
          renderOpen();

          emitState({ orchestratorStatus: status });

          expect(screen.getByText('0 / 13')).toBeInTheDocument();
        },
      );

      it('stays ticked when a new run starts once the milestone is recorded', () => {
        setupStore();
        renderOpen();
        emitState({ orchestratorStatus: 'completed' });
        recordFirstAiGeneration();

        emitState({ orchestratorStatus: 'decomposing' });

        expect(screen.getByText('1 / 13')).toBeInTheDocument();
      });

      it('would untick on the next run without the record: the status alone is not enough', () => {
        setupStore();
        renderOpen();
        emitState({ orchestratorStatus: 'completed' });

        emitState({ orchestratorStatus: 'decomposing' });

        expect(screen.getByText('0 / 13')).toBeInTheDocument();
      });
    });

    it('drops a task back to incomplete when the state that satisfied it goes away', () => {
      // The listener rebuilds the whole set rather than adding to it, so an
      // undo has to be able to un-complete a task.
      setupStore();
      renderOpen();

      emitState({ entityAudio: { 'ent-1': { assetId: 'asset-1' } } });
      expect(screen.getByText('1 / 13')).toBeInTheDocument();

      emitState({ entityAudio: {} });
      expect(screen.getByText('0 / 13')).toBeInTheDocument();
    });
  });
});
