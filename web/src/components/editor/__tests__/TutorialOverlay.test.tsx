/**
 * Tests for TutorialOverlay — rendering, step navigation, skip, complete,
 * action-required disabling, bubble positioning.
 *
 * @vitest-environment jsdom
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@/test/utils/componentTestUtils';
import { TutorialOverlay, ARROW_KEY_ROLES, KEYLESS_INPUT_TYPES } from '../TutorialOverlay';
import { useIsDialogOpen } from '@spawnforge/ui';
import { useOnboardingStore } from '@/stores/onboardingStore';

vi.mock('@/stores/onboardingStore', () => ({
  useOnboardingStore: vi.fn(() => ({})),
}));

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: Object.assign(vi.fn(() => ({})), { subscribe: vi.fn(() => vi.fn()) }),
}));

vi.mock('@/data/tutorials', () => ({
  TUTORIALS: [
    {
      id: 'basics',
      name: 'Getting Started',
      steps: [
        { title: 'Welcome', description: 'Welcome to SpawnForge!', target: null, targetPosition: null, actionRequired: null, autoAdvance: false },
        { title: 'Select Entity', description: 'Click an entity in the viewport.', target: '[data-testid="viewport"]', targetPosition: 'bottom', actionRequired: { type: 'select-entity', value: null }, autoAdvance: true },
        { title: 'Done', description: 'You completed the tutorial!', target: null, targetPosition: null, actionRequired: null, autoAdvance: false },
      ],
    },
    {
      // One step per targetPosition, all pointing at the same stubbed element.
      id: 'placement',
      name: 'Placement',
      steps: ['top', 'bottom', 'left', 'right'].map((pos) => ({
        title: `Placed ${pos}`,
        description: 'Where does the bubble go?',
        target: '[data-testid="placement-target"]',
        targetPosition: pos,
        actionRequired: null,
        autoAdvance: false,
      })),
    },
  ],
}));

const mockAdvanceTutorial = vi.fn();
const mockRetreatTutorial = vi.fn();
const mockSkipTutorial = vi.fn();
const mockCompleteTutorial = vi.fn();

function setupStore(overrides: {
  activeTutorial?: string | null;
  tutorialStep?: number;
} = {}) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.mocked(useOnboardingStore).mockImplementation((selector: any) => {
    const state = {
      activeTutorial: 'activeTutorial' in overrides ? overrides.activeTutorial : 'basics',
      tutorialStep: overrides.tutorialStep ?? 0,
      advanceTutorial: mockAdvanceTutorial,
      retreatTutorial: mockRetreatTutorial,
      skipTutorial: mockSkipTutorial,
      completeTutorial: mockCompleteTutorial,
    };
    return selector(state);
  });
}

describe('TutorialOverlay', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  // ── No active tutorial ────────────────────────────────────────────────

  it('renders nothing when no active tutorial', () => {
    setupStore({ activeTutorial: null });
    const { container } = render(<TutorialOverlay />);
    expect(container.innerHTML).toBe('');
  });

  // ── Basic rendering ───────────────────────────────────────────────────

  it('reports tutorial-bubble presence to the celebration gate and clears it on unmount', () => {
    function Probe() { return <span data-testid="dialog-presence">{String(useIsDialogOpen())}</span>; }
    setupStore();
    const { rerender } = render(<><TutorialOverlay /><Probe /></>);
    expect(screen.getByTestId('dialog-presence')).toHaveTextContent('true');
    setupStore({ activeTutorial: null });
    rerender(<><TutorialOverlay /><Probe /></>);
    expect(screen.getByTestId('dialog-presence')).toHaveTextContent('false');
  });

  it('renders step title and description', () => {
    setupStore();
    render(<TutorialOverlay />);
    expect(screen.getByText('Welcome')).toBeInTheDocument();
    expect(screen.getByText('Welcome to SpawnForge!')).toBeInTheDocument();
  });

  it('renders step counter', () => {
    setupStore();
    render(<TutorialOverlay />);
    expect(screen.getByText('Step 1 of 3')).toBeInTheDocument();
  });

  it('renders step number badge', () => {
    setupStore();
    render(<TutorialOverlay />);
    expect(screen.getByText('1')).toBeInTheDocument();
  });

  it('renders Next button on non-last step', () => {
    setupStore();
    render(<TutorialOverlay />);
    expect(screen.getByText('Next')).toBeInTheDocument();
  });

  it('renders Skip Tutorial button', () => {
    setupStore();
    render(<TutorialOverlay />);
    expect(screen.getByText('Skip Tutorial')).toBeInTheDocument();
  });

  // ── Navigation ────────────────────────────────────────────────────────

  it('advances tutorial on Next click', () => {
    setupStore();
    render(<TutorialOverlay />);
    fireEvent.click(screen.getByText('Next'));
    expect(mockAdvanceTutorial).toHaveBeenCalledOnce();
  });

  it('skips tutorial on Skip click', () => {
    setupStore();
    render(<TutorialOverlay />);
    fireEvent.click(screen.getByText('Skip Tutorial'));
    expect(mockSkipTutorial).toHaveBeenCalledOnce();
  });

  // The header X is a 44px target with its own accessible name, not a 24px
  // icon named only by a hover title.
  it('skips tutorial on the X button, which is a named 44px target', () => {
    setupStore();
    render(<TutorialOverlay />);
    const x = screen.getByRole('button', { name: 'Skip tutorial' });
    expect(x.getAttribute('aria-label')).toBe('Skip tutorial');
    expect(x.className.split(/\s+/)).toEqual(expect.arrayContaining(['min-h-11', 'min-w-11']));
    fireEvent.click(x);
    expect(mockSkipTutorial).toHaveBeenCalledOnce();
  });

  // ── Last step ─────────────────────────────────────────────────────────

  it('renders Complete button on last step', () => {
    setupStore({ tutorialStep: 2 });
    render(<TutorialOverlay />);
    expect(screen.getByText('Complete')).toBeInTheDocument();
  });

  it('completes tutorial on Complete click', () => {
    setupStore({ tutorialStep: 2 });
    render(<TutorialOverlay />);
    fireEvent.click(screen.getByText('Complete'));
    expect(mockCompleteTutorial).toHaveBeenCalledOnce();
  });

  it('renders last step title', () => {
    setupStore({ tutorialStep: 2 });
    render(<TutorialOverlay />);
    expect(screen.getByText('Done')).toBeInTheDocument();
    expect(screen.getByText('Step 3 of 3')).toBeInTheDocument();
  });

  // ── Action-required step ──────────────────────────────────────────────

  it('disables Next when action is required and not completed', () => {
    setupStore({ tutorialStep: 1 });
    render(<TutorialOverlay />);
    const nextBtn = screen.getByText('Next').closest('button');
    expect(nextBtn?.hasAttribute('disabled')).toBe(true);
  });

  it('renders action step content', () => {
    setupStore({ tutorialStep: 1 });
    render(<TutorialOverlay />);
    expect(screen.getByText('Select Entity')).toBeInTheDocument();
    expect(screen.getByText('Click an entity in the viewport.')).toBeInTheDocument();
  });

  // ── Backdrop ──────────────────────────────────────────────────────────

  it('renders backdrop overlay', () => {
    setupStore();
    render(<TutorialOverlay />);
    const backdrop = document.querySelector('.fixed.inset-0');
    expect(backdrop).not.toBeNull();
  });

  // ── Keyboard navigation ───────────────────────────────────────────────

  it('closes tutorial on Escape key', () => {
    setupStore();
    render(<TutorialOverlay />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(mockSkipTutorial).toHaveBeenCalledOnce();
  });

  it('advances tutorial on ArrowRight key (no action required)', () => {
    setupStore(); // step 0 has no actionRequired
    render(<TutorialOverlay />);
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(mockAdvanceTutorial).toHaveBeenCalledOnce();
  });

  it('does not advance on ArrowRight when action is required', () => {
    setupStore({ tutorialStep: 1 }); // step 1 has actionRequired
    render(<TutorialOverlay />);
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(mockAdvanceTutorial).not.toHaveBeenCalled();
  });

  it('completes tutorial on ArrowRight at last step', () => {
    setupStore({ tutorialStep: 2 }); // last step, no actionRequired
    render(<TutorialOverlay />);
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(mockCompleteTutorial).toHaveBeenCalledOnce();
  });

  it('retreats tutorial on ArrowLeft key when not on first step', () => {
    setupStore({ tutorialStep: 2 });
    render(<TutorialOverlay />);
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(mockRetreatTutorial).toHaveBeenCalledOnce();
  });

  // Action steps ask the user to type. Their keys move the caret or close the
  // field's own popup; they must not also step or end the tour.
  it.each([
    ['an input', () => Object.assign(document.createElement('input'), { type: 'text' })],
    ['a textarea', () => document.createElement('textarea')],
    ['a contenteditable', () => {
      const el = document.createElement('div');
      el.contentEditable = 'true';
      // jsdom does not derive isContentEditable from the attribute.
      Object.defineProperty(el, 'isContentEditable', { value: true });
      return el;
    }],
  ])('ignores its keys while the user types in %s', (_case, make) => {
    setupStore({ tutorialStep: 2 });
    render(<TutorialOverlay />);
    const field = make();
    document.body.appendChild(field);
    try {
      for (const key of ['ArrowLeft', 'ArrowRight', 'Escape']) fireEvent.keyDown(field, { key });
    } finally {
      field.remove();
    }
    expect(mockRetreatTutorial).not.toHaveBeenCalled();
    expect(mockCompleteTutorial).not.toHaveBeenCalled();
    expect(mockSkipTutorial).not.toHaveBeenCalled();
  });

  // Arrows ARE the interaction on these controls: they change a slider's value
  // or a radio group's selection, and must not also step the tour.
  it.each([
    ['a range input', () => Object.assign(document.createElement('input'), { type: 'range' })],
    ['a radio input', () => Object.assign(document.createElement('input'), { type: 'radio' })],
    ['a tab inside a tablist', () => {
      const list = document.createElement('div');
      list.setAttribute('role', 'tablist');
      const tab = document.createElement('button');
      tab.setAttribute('role', 'tab');
      list.appendChild(tab);
      return tab;
    }],
  ])('leaves the arrow keys to %s', (_case, make) => {
    setupStore({ tutorialStep: 2 });
    render(<TutorialOverlay />);
    const control = make();
    document.body.appendChild(control.closest('[role="tablist"]') ?? control);
    try {
      fireEvent.keyDown(control, { key: 'ArrowLeft' });
      fireEvent.keyDown(control, { key: 'ArrowRight' });
      expect(mockRetreatTutorial).not.toHaveBeenCalled();
      expect(mockCompleteTutorial).not.toHaveBeenCalled();
      // Escape is not theirs, so it still skips the tour.
      fireEvent.keyDown(control, { key: 'Escape' });
      expect(mockSkipTutorial).toHaveBeenCalledOnce();
    } finally {
      (control.closest('[role="tablist"]') ?? control).remove();
    }
  });

  // Every arrow-driven ARIA role, listed literally rather than read off
  // ARROW_KEY_ROLES: a role dropped from the set must turn its own case red,
  // not quietly remove the case. The equality check below catches the other
  // direction, a role added to the set with no case here.
  const ARROW_ROLES = [
    'slider', 'spinbutton', 'radio', 'radiogroup', 'tab', 'tablist', 'tree', 'treeitem',
    'listbox', 'option', 'menu', 'menubar', 'menuitem', 'menuitemradio', 'menuitemcheckbox',
    'grid', 'gridcell', 'combobox', 'application',
  ];

  it('covers exactly the roles the overlay leaves the arrows to', () => {
    expect(ARROW_ROLES).toHaveLength(19);
    expect([...ARROW_KEY_ROLES].sort()).toEqual([...ARROW_ROLES].sort());
  });

  // The editor viewport is a focused <canvas role="application"> (CanvasArea),
  // and in play mode the engine steers with ArrowLeft/ArrowRight without
  // consuming the event. On the last card ("Press Stop") steering must not
  // finish the tour. The same canvas without the role is the control: it shows
  // the keys reach the tour's handler, so the role is what decides.
  it('leaves the arrow keys to the focused viewport canvas on the last step', () => {
    setupStore({ tutorialStep: 2 });
    render(<TutorialOverlay />);
    expect(screen.getByText('Step 3 of 3')).toBeInTheDocument();
    const canvas = document.createElement('canvas');
    canvas.setAttribute('role', 'application');
    canvas.tabIndex = 0;
    document.body.appendChild(canvas);
    try {
      canvas.focus();
      expect(document.activeElement).toBe(canvas);
      fireEvent.keyDown(canvas, { key: 'ArrowRight' });
      fireEvent.keyDown(canvas, { key: 'ArrowLeft' });
      expect(mockCompleteTutorial).not.toHaveBeenCalled();
      expect(mockAdvanceTutorial).not.toHaveBeenCalled();
      expect(mockRetreatTutorial).not.toHaveBeenCalled();

      canvas.removeAttribute('role');
      fireEvent.keyDown(canvas, { key: 'ArrowRight' });
      expect(mockCompleteTutorial).toHaveBeenCalledOnce();
    } finally {
      canvas.remove();
    }
  });

  // The role can sit on a surface AROUND the focused element: SceneBrowser's
  // delete confirm/cancel are plain <button>s inside role="option" rows of a
  // role="listbox". The button has no role, so only the ancestor lookup keeps
  // the arrows from stepping the tour. The same button outside the row is the
  // control: it shows the keys reach the tour's handler.
  it('leaves the arrow keys to a role-less button inside an option row', () => {
    setupStore({ tutorialStep: 2 });
    render(<TutorialOverlay />);
    const list = document.createElement('div');
    list.setAttribute('role', 'listbox');
    const row = document.createElement('div');
    row.setAttribute('role', 'option');
    const button = document.createElement('button');
    row.appendChild(button);
    list.appendChild(row);
    document.body.appendChild(list);
    try {
      expect(button.hasAttribute('role')).toBe(false);
      fireEvent.keyDown(button, { key: 'ArrowLeft' });
      fireEvent.keyDown(button, { key: 'ArrowRight' });
      expect(mockRetreatTutorial).not.toHaveBeenCalled();
      expect(mockCompleteTutorial).not.toHaveBeenCalled();
      fireEvent.keyDown(button, { key: 'Escape' });
      expect(mockSkipTutorial).toHaveBeenCalledOnce();

      document.body.appendChild(button);
      fireEvent.keyDown(button, { key: 'ArrowRight' });
      expect(mockCompleteTutorial).toHaveBeenCalledOnce();
    } finally {
      list.remove();
      button.remove();
    }
  });

  // The widget carries the role itself, so it is the nearest [role] to the key
  // target: a tab inside a tablist would never reach the tablist role.
  it.each(ARROW_ROLES)('leaves the arrow keys to a role=%s widget, and Escape still skips', (role) => {
    setupStore({ tutorialStep: 2 });
    render(<TutorialOverlay />);
    const widget = document.createElement('div');
    widget.setAttribute('role', role);
    widget.tabIndex = 0;
    document.body.appendChild(widget);
    try {
      expect(widget.closest('[role]')).toBe(widget);
      fireEvent.keyDown(widget, { key: 'ArrowLeft' });
      fireEvent.keyDown(widget, { key: 'ArrowRight' });
      expect(mockRetreatTutorial).not.toHaveBeenCalled();
      expect(mockCompleteTutorial).not.toHaveBeenCalled();
      fireEvent.keyDown(widget, { key: 'Escape' });
      expect(mockSkipTutorial).toHaveBeenCalledOnce();
    } finally {
      widget.remove();
    }
  });

  // A role whose arrows are not its own (a button, a link) leaves them to the
  // tour: having a role is not enough, it has to be one of the set.
  it.each(['button', 'link'])('keeps the arrow keys on a role=%s element', (role) => {
    setupStore({ tutorialStep: 2 });
    render(<TutorialOverlay />);
    const el = document.createElement('div');
    el.setAttribute('role', role);
    el.tabIndex = 0;
    document.body.appendChild(el);
    try {
      fireEvent.keyDown(el, { key: 'ArrowLeft' });
    } finally {
      el.remove();
    }
    expect(mockRetreatTutorial).toHaveBeenCalledOnce();
  });

  // Every input type that takes no keys of its own (the keep-free side of the
  // input branch), listed literally rather than read off KEYLESS_INPUT_TYPES:
  // a type dropped from the set must turn its own case red, not quietly remove
  // the case. The equality check catches a type added with no case here.
  const KEYLESS_TYPES = ['button', 'submit', 'reset', 'checkbox', 'color', 'file', 'image'];

  it('covers exactly the input types the overlay treats as keyless', () => {
    expect(KEYLESS_TYPES).toHaveLength(7);
    expect([...KEYLESS_INPUT_TYPES].sort()).toEqual([...KEYLESS_TYPES].sort());
  });

  // Arrows and Escape on a keyless input are still the tour's.
  it.each(KEYLESS_TYPES)('keeps its keys while focus is on a type=%s input', (type) => {
    setupStore({ tutorialStep: 2 });
    render(<TutorialOverlay />);
    const control = Object.assign(document.createElement('input'), { type });
    document.body.appendChild(control);
    try {
      // jsdom turns a type it does not know back into 'text', which would test
      // the other branch.
      expect(control.type).toBe(type);
      fireEvent.keyDown(control, { key: 'ArrowLeft' });
      fireEvent.keyDown(control, { key: 'Escape' });
    } finally {
      control.remove();
    }
    expect(mockRetreatTutorial).toHaveBeenCalledOnce();
    expect(mockSkipTutorial).toHaveBeenCalledOnce();
  });

  // The control for the cases above: through the same harness, an input the
  // user types into keeps the arrows and Escape for itself.
  it.each(['text', 'number'])('leaves its keys to a type=%s input', (type) => {
    setupStore({ tutorialStep: 2 });
    render(<TutorialOverlay />);
    const field = Object.assign(document.createElement('input'), { type });
    document.body.appendChild(field);
    try {
      expect(field.type).toBe(type);
      fireEvent.keyDown(field, { key: 'ArrowLeft' });
      fireEvent.keyDown(field, { key: 'Escape' });
    } finally {
      field.remove();
    }
    expect(mockRetreatTutorial).not.toHaveBeenCalled();
    expect(mockSkipTutorial).not.toHaveBeenCalled();
  });

  // A tour step can point at a control that opens its own dialog (Export).
  // That dialog's keys are its own: Escape closes it, not the tour.
  it.each(['dialog', 'alertdialog'])('ignores keys from inside another role=%s', (role) => {
    setupStore({ tutorialStep: 2 });
    render(<TutorialOverlay />);
    const other = document.createElement('div');
    other.setAttribute('role', role);
    const inside = document.createElement('button');
    other.appendChild(inside);
    document.body.appendChild(other);
    try {
      for (const key of ['Escape', 'ArrowLeft', 'ArrowRight']) fireEvent.keyDown(inside, { key });
      expect(mockSkipTutorial).not.toHaveBeenCalled();
      expect(mockRetreatTutorial).not.toHaveBeenCalled();
      expect(mockCompleteTutorial).not.toHaveBeenCalled();
    } finally {
      other.remove();
    }
  });

  it('still takes keys from inside its own bubble', () => {
    setupStore({ tutorialStep: 2 });
    render(<TutorialOverlay />);
    fireEvent.keyDown(screen.getByRole('button', { name: /^(Next|Complete)$/ }), { key: 'Escape' });
    expect(mockSkipTutorial).toHaveBeenCalledOnce();
  });

  // On an action step Next is disabled, so focus goes to the dialog itself:
  // a keyboard user still lands in the tour, not on the page behind it.
  it('focuses the dialog when Next is disabled on an action step', () => {
    setupStore({ tutorialStep: 1 });
    render(<TutorialOverlay />);
    expect(document.activeElement).toBe(screen.getByRole('dialog'));
  });

  it('still steps with the arrows from a button, and ignores modified or consumed keys', () => {
    setupStore({ tutorialStep: 2 });
    render(<TutorialOverlay />);
    const button = document.createElement('button');
    document.body.appendChild(button);
    try {
      fireEvent.keyDown(button, { key: 'ArrowLeft', altKey: true });
      fireEvent.keyDown(button, { key: 'ArrowLeft', ctrlKey: true });
      const consumed = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      consumed.preventDefault();
      button.dispatchEvent(consumed);
      expect(mockRetreatTutorial).not.toHaveBeenCalled();
      expect(mockSkipTutorial).not.toHaveBeenCalled();

      fireEvent.keyDown(button, { key: 'ArrowLeft' });
      expect(mockRetreatTutorial).toHaveBeenCalledOnce();
    } finally {
      button.remove();
    }
  });

  it('does not retreat on ArrowLeft when on first step', () => {
    setupStore({ tutorialStep: 0 });
    render(<TutorialOverlay />);
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(mockRetreatTutorial).not.toHaveBeenCalled();
  });

  it('does not respond to keyboard when no tutorial active', () => {
    setupStore({ activeTutorial: null });
    render(<TutorialOverlay />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(mockSkipTutorial).not.toHaveBeenCalled();
  });
});

// ── Bubble placement ────────────────────────────────────────────────────
//
// Every targeted step anchors the bubble to the side facing its target: `top`
// when the bubble is below (or beside) it, `bottom` when it is above, and caps
// it with max-height at the room on that side. So the no-overlap and
// stays-on-screen properties hold whatever height the bubble really renders at.

type Position = 'top' | 'bottom' | 'left' | 'right';
const STEP_OF: Record<Position, number> = { top: 0, bottom: 1, left: 2, right: 3 };
const EDGE = 16;
const GAP = 16;

describe('TutorialOverlay bubble placement', () => {
  const originalW = window.innerWidth;
  const originalH = window.innerHeight;

  afterEach(() => {
    cleanup();
    document.querySelectorAll('[data-testid="placement-target"]').forEach((el) => el.remove());
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalW });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalH });
  });

  function place(
    position: Position,
    r: { left: number; top: number; width: number; height: number },
    viewport: { w: number; h: number },
  ) {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: viewport.w });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: viewport.h });
    setupStore({ activeTutorial: 'placement', tutorialStep: STEP_OF[position] });
    const target = document.createElement('div');
    target.setAttribute('data-testid', 'placement-target');
    const right = r.left + r.width;
    const bottom = r.top + r.height;
    target.getBoundingClientRect = () =>
      ({ ...r, x: r.left, y: r.top, right, bottom, toJSON: () => r }) as DOMRect;
    document.body.appendChild(target);
    render(<TutorialOverlay />);
    const bubble = screen.getByTestId('tutorial-bubble');
    return {
      bubble,
      right,
      bottom,
      left: parseFloat(bubble.style.left),
      width: parseFloat(bubble.style.width),
      top: parseFloat(bubble.style.top),
      maxHeight: parseFloat(bubble.style.maxHeight),
    };
  }

  // clampLeft doing real work: centred on this target the bubble would start at
  // 164px and end at 452px on a 320px screen.
  it('keeps a bottom step inside a 320px screen when its target is at the right edge', () => {
    const b = place('bottom', { left: 300, top: 40, width: 16, height: 16 }, { w: 320, h: 640 });
    expect(b.width).toBe(320 - 2 * EDGE);
    expect(b.left).toBeGreaterThanOrEqual(EDGE);
    expect(b.left + b.width).toBeLessThanOrEqual(320 - EDGE);
    expect(b.top).toBe(b.bottom + GAP);
  });

  // 118px above, 178px below: neither side has the full budget, so the bubble
  // takes the roomier side and is capped to it, scrolling if it has to.
  it('caps a bottom step to the room below when the viewport is too short for either side', () => {
    const b = place('bottom', { left: 400, top: 150, width: 40, height: 40 }, { w: 1024, h: 400 });
    expect(b.bubble.style.bottom).toBe('');
    expect(b.top).toBe(b.bottom + GAP);
    expect(b.maxHeight).toBe(400 - b.bottom - GAP - EDGE);
    expect(b.top).toBeGreaterThanOrEqual(EDGE);
    expect(b.top + b.maxHeight).toBeLessThanOrEqual(400 - EDGE);
  });

  // The same fallback when the step's own side is the smaller one: neither side
  // has the budget, so the bubble goes to the OTHER side, anchored to the edge
  // facing the target and capped at the room there.
  //   300/560: 268px above, 188px below (both usable, above roomier).
  //   250/400: 218px above, 78px below (below too small even for a card).
  it.each([
    [300, 560],
    [250, 400],
  ])('puts a bottom step above its target (top %i, viewport %i) when above has more room', (top, h) => {
    const b = place('bottom', { left: 400, top, width: 40, height: 40 }, { w: 1024, h });
    expect(b.bubble.style.top).toBe('');
    expect(b.bubble.style.bottom).toBe(`${h - top + GAP}px`);
    expect(b.maxHeight).toBe(top - GAP - EDGE);
  });

  // 188px above, 268px below: a top step goes below, the side with more room.
  it('puts a top step below its target when below has more room and neither has the budget', () => {
    const b = place('top', { left: 400, top: 220, width: 40, height: 40 }, { w: 1024, h: 560 });
    expect(b.bubble.style.bottom).toBe('');
    expect(b.top).toBe(260 + GAP);
    expect(b.maxHeight).toBe(560 - 260 - GAP - EDGE);
  });

  it('falls back to a centred card, capped to the viewport, when neither side has usable room', () => {
    const b = place('bottom', { left: 400, top: 100, width: 40, height: 40 }, { w: 1024, h: 240 });
    expect(b.bubble.style.top).toBe('50%');
    expect(b.bubble.style.transform).toBe('translateY(-50%)');
    expect(b.maxHeight).toBe(240 - 2 * EDGE);
  });

  it('puts a top step below a target near the top of the viewport', () => {
    const b = place('top', { left: 400, top: 30, width: 40, height: 30 }, { w: 1024, h: 768 });
    expect(b.bubble.style.bottom).toBe('');
    expect(b.top).toBe(b.bottom + GAP);
  });

  // Both sides have the full budget (418px above, 588px below), so the step's
  // own preference decides.
  it('puts a top step above its target when both sides have room, anchored by its bottom edge', () => {
    const b = place('top', { left: 400, top: 450, width: 40, height: 30 }, { w: 1024, h: 1100 });
    expect(b.bubble.style.top).toBe('');
    expect(b.bubble.style.bottom).toBe(`${1100 - 450 + GAP}px`);
    expect(b.maxHeight).toBe(450 - GAP - EDGE);
  });

  it('puts a bottom step below its target when both sides have room', () => {
    const b = place('bottom', { left: 400, top: 450, width: 40, height: 30 }, { w: 1024, h: 1100 });
    expect(b.bubble.style.bottom).toBe('');
    expect(b.top).toBe(b.bottom + GAP);
    expect(b.maxHeight).toBe(1100 - b.bottom - GAP - EDGE);
  });

  // Beside the target, vertically centred on it within a 380px budget:
  // 300 + 20 - 190 = 130, and max-height is the room from there down.
  it('puts a right step beside its target, centred on it', () => {
    const b = place('right', { left: 100, top: 300, width: 40, height: 40 }, { w: 1024, h: 768 });
    expect(b.left).toBe(b.right + GAP);
    expect(b.top).toBe(130);
    expect(b.maxHeight).toBe(768 - EDGE - 130);
  });

  it('puts a left step beside its target, centred on it', () => {
    const b = place('left', { left: 600, top: 300, width: 40, height: 40 }, { w: 1024, h: 768 });
    expect(b.left + b.width).toBe(600 - GAP);
    expect(b.top).toBe(130);
    expect(b.maxHeight).toBe(768 - EDGE - 130);
  });

  // Centring on a target near the bottom would run past the viewport, so the
  // budget is pulled up to end at the bottom margin: 768 - 16 - 380 = 372.
  it('keeps a side step on screen when its target is near the bottom', () => {
    const b = place('right', { left: 100, top: 700, width: 40, height: 40 }, { w: 1024, h: 768 });
    expect(b.top).toBe(372);
    expect(b.maxHeight).toBe(380);
  });

  // No room beside the target on a phone: clamping alone would slide the
  // bubble back over it, so it goes below instead.
  it.each<[Position, number]>([
    ['left', 100],
    ['right', 200],
  ])('moves a %s step below its target on a 320px screen', (position, targetLeft) => {
    const b = place(position, { left: targetLeft, top: 300, width: 40, height: 40 }, { w: 320, h: 640 });
    expect(b.bubble.style.bottom).toBe('');
    expect(b.top).toBe(b.bottom + GAP);
    expect(b.left).toBeGreaterThanOrEqual(EDGE);
    expect(b.left + b.width).toBeLessThanOrEqual(320 - EDGE);
    expect(b.top + b.maxHeight).toBeLessThanOrEqual(640 - EDGE);
  });

  // ...or above, when there is more room there: 368px above, 168px below.
  it.each<[Position, number]>([
    ['left', 100],
    ['right', 200],
  ])('moves a %s step above its target on a 320px screen when above has more room', (position, targetLeft) => {
    const b = place(position, { left: targetLeft, top: 400, width: 40, height: 40 }, { w: 320, h: 640 });
    expect(b.bubble.style.top).toBe('');
    expect(b.bubble.style.bottom).toBe(`${640 - 400 + GAP}px`);
    expect(b.maxHeight).toBe(400 - GAP - EDGE);
    expect(b.left).toBeGreaterThanOrEqual(EDGE);
    expect(b.left + b.width).toBeLessThanOrEqual(320 - EDGE);
  });
});
