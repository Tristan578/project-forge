/**
 * Tutorial overlay component that guides users through interactive tutorials.
 * Highlights UI elements and shows step-by-step instructions.
 */

'use client';

import { useState, useEffect, useCallback, useMemo, useRef, useId, useSyncExternalStore } from 'react';
import { X, ChevronRight, Trophy } from 'lucide-react';
import { useOnboardingStore } from '@/stores/onboardingStore';
import { useEditorStore, type EditorState } from '@/stores/editorStore';
import { TUTORIALS, type TutorialStep } from '@/data/tutorials';

type RequiredAction = NonNullable<TutorialStep['actionRequired']>;

/** The first match that can be seen. A drawer keeps its content while it is closed, beside the screen. */
const findVisible = (selector: string) =>
  [...document.querySelectorAll(selector)].find((element) => element.closest('[inert], [aria-hidden="true"]') === null);

/** The engine sends the same values again with each selection, and that is no edit. */
const isOther = (now: unknown, was: unknown) => now !== was && JSON.stringify(now) !== JSON.stringify(was);

/**
 * Whether the editor, which went from `was` to `now`, is as a step asks. The two are the same when
 * nothing has changed, because what a step asks for can be there already.
 */
const IS_DONE: Record<RequiredAction['type'], (now: EditorState, was: EditorState, value?: string) => boolean> = {
  'shows': (_now, _was, selector = '') => findVisible(selector) !== undefined,
  'select-entity': (now) => now.primaryId !== null,
  // Another selection brings other values too, and is not an edit.
  'transform-change': (now, was) => isOther(now.primaryTransform, was.primaryTransform)
    && now.primaryTransform !== null && now.primaryTransform.entityId === was.primaryTransform?.entityId,
  'material-change': (now, was) => isOther(now.primaryMaterial, was.primaryMaterial) && was.primaryMaterial !== null && now.primaryId === was.primaryId,
  'entity-created': (now, was) => Object.keys(now.sceneGraph.nodes).length > Object.keys(was.sceneGraph.nodes).length,
  'play-mode': (now, was) => now.engineMode === 'play' && was.engineMode === 'edit',
  'edit-mode': (now, was) => now.engineMode === 'edit' && was.engineMode !== 'edit',
  'physics-enabled': (now) => now.physicsEnabled,
  'script-edit': (now, was, template) => {
    const script = now.primaryId === null ? undefined : now.allScripts[now.primaryId];
    return template === undefined ? script !== undefined && now.allScripts !== was.allScripts : script?.template === template;
  },
};

export function TutorialOverlay() {
  const activeTutorialId = useOnboardingStore((s) => s.activeTutorial);
  const tutorialStep = useOnboardingStore((s) => s.tutorialStep);
  const advanceTutorial = useOnboardingStore((s) => s.advanceTutorial);
  const retreatTutorial = useOnboardingStore((s) => s.retreatTutorial);
  const skipTutorial = useOnboardingStore((s) => s.skipTutorial);
  const completeTutorial = useOnboardingStore((s) => s.completeTutorial);

  const [actionCompleted, setActionCompleted] = useState(false);
  const [highlightRect, setHighlightRect] = useState<DOMRect | null>(null);

  // Compute tutorial and step data
  const tutorial = useMemo(
    () => (activeTutorialId ? TUTORIALS.find((t) => t.id === activeTutorialId) : null),
    [activeTutorialId]
  );

  const currentStep = useMemo(
    () => (tutorial ? tutorial.steps[tutorialStep] : null),
    [tutorial, tutorialStep]
  );

  const isLastStep = useMemo(
    () => (tutorial ? tutorialStep === tutorial.steps.length - 1 : false),
    [tutorial, tutorialStep]
  );

  // Prev-value pattern: Reset actionCompleted when step changes
  const [prevStep_, setPrevStep_] = useState(tutorialStep);
  if (prevStep_ !== tutorialStep) {
    setPrevStep_(tutorialStep);
    setActionCompleted(currentStep?.actionRequired ? false : true);
  }

  // Prev-value pattern: Update highlightRect when target changes
  const [prevTarget, setPrevTarget] = useState(currentStep?.target ?? '');
  if (prevTarget !== (currentStep?.target ?? '')) {
    setPrevTarget(currentStep?.target ?? '');
    if (!currentStep?.target) {
      setHighlightRect(null);
    }
  }

  const handleNext = useCallback(() => {
    if (isLastStep) {
      completeTutorial();
    } else {
      advanceTutorial();
    }
  }, [isLastStep, completeTutorial, advanceTutorial]);

  const handleSkip = useCallback(() => {
    skipTutorial();
  }, [skipTutorial]);

  // Keyboard navigation: Escape closes, ArrowRight/ArrowLeft navigates steps.
  // Use a ref to hold the latest handler state so the listener itself only
  // re-registers when activeTutorialId changes (not on every step transition).
  const keyHandlerState = useRef({
    isLastStep,
    currentStep,
    tutorialStep,
    skipTutorial,
    completeTutorial,
    advanceTutorial,
    retreatTutorial,
  });
  useEffect(() => {
    keyHandlerState.current = {
      isLastStep,
      currentStep,
      tutorialStep,
      skipTutorial,
      completeTutorial,
      advanceTutorial,
      retreatTutorial,
    };
  });

  useEffect(() => {
    if (!activeTutorialId) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      // The listener is window-wide, and action steps ask the user to type
      // (a chat prompt, an entity name). Arrow keys there move the caret and
      // Escape belongs to that field or its popup; neither may also step or
      // end the tour. Modified keys and keys another handler consumed are
      // left alone for the same reason.
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (targetOwnsKey(e.target, e.key)) return;
      const s = keyHandlerState.current;
      switch (e.key) {
        case 'Escape':
          s.skipTutorial();
          break;
        case 'ArrowRight':
          if (s.isLastStep) {
            s.completeTutorial();
          } else if (!s.currentStep?.actionRequired) {
            s.advanceTutorial();
          }
          break;
        case 'ArrowLeft':
          if (s.tutorialStep > 0) {
            s.retreatTutorial();
          }
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeTutorialId]);

  // Keep the highlight on the target. A panel can open, close or move it at any time.
  const target = currentStep?.target;
  const opener = currentStep?.opener;
  useEffect(() => {
    if (!target) return;

    const updateHighlight = () => {
      const rect = (findVisible(target) ?? (opener ? findVisible(opener) : undefined))?.getBoundingClientRect() ?? null;
      setHighlightRect((shown) => (
        shown && rect && shown.left === rect.left && shown.top === rect.top && shown.width === rect.width && shown.height === rect.height ? shown : rect
      ));
    };

    updateHighlight();
    window.addEventListener('resize', updateHighlight, { passive: true });
    const timer = setInterval(updateHighlight, LOOK_AGAIN_MS);
    return () => {
      window.removeEventListener('resize', updateHighlight);
      clearInterval(timer);
    };
  }, [target, opener]);

  // Notice that the person has done what the step asks for
  useEffect(() => {
    const action = currentStep?.actionRequired;
    if (!action) return;

    let advance: ReturnType<typeof setTimeout> | undefined;
    /** An object is selected, and the material in the store is still that of the one before. */
    let isMaterialOld = false;
    const check = (now: EditorState, was: EditorState) => {
      if (now.primaryId !== was.primaryId) isMaterialOld = now.primaryMaterial === was.primaryMaterial;
      else if (isMaterialOld && now.primaryMaterial !== was.primaryMaterial) {
        // Its own arrives now, which is not an edit.
        isMaterialOld = false;
        was = now;
      }
      // Once: a drag changes the object many times, and each would skip a step.
      if (!IS_DONE[action.type](now, was, action.value)) return;
      stopWatching();
      setActionCompleted(true);
      if (currentStep.autoAdvance) advance = setTimeout(() => advanceTutorial(), currentStep.delay ?? 500);
    };
    const unsubscribe = useEditorStore.subscribe(check);
    const timer = setInterval(() => { check(useEditorStore.getState(), useEditorStore.getState()); }, LOOK_AGAIN_MS);
    const stopWatching = () => {
      unsubscribe();
      clearInterval(timer);
    };
    return () => {
      stopWatching();
      clearTimeout(advance);
    };
  }, [currentStep, advanceTutorial]);

  // Early return after all hooks
  if (!activeTutorialId || !tutorial || !currentStep) return null;

  // Blocking is an explicit opt-in on the tutorial (`blocksPage`), set only by
  // the "What can SpawnForge do?" tour: its promise that it spends nothing
  // would otherwise be one stray click on the highlighted Quick Start, Play or
  // Export away from false (#10171). It is NOT inferred from a step lacking an
  // actionRequired: the older tutorials end on such a step ("Press Stop to
  // return to Edit Mode") while the engine is still playing, and must leave
  // the Stop button reachable, exactly as before. A step that asks the user to
  // DO something never blocks: the click on the real control is the step.
  const blocksPage = tutorial.blocksPage === true && !currentStep.actionRequired;
  const pointerEvents = blocksPage ? 'pointer-events-auto' : 'pointer-events-none';

  return (
    <>
      {/* Backdrop with spotlight */}
      <div
        data-testid="tutorial-backdrop"
        aria-hidden="true"
        className={`fixed inset-0 z-[100] bg-black/60 ${pointerEvents}`}
      />

      {/* Highlight border */}
      {highlightRect && (
        <div
          data-testid="tutorial-highlight"
          aria-hidden="true"
          className={`fixed z-[101] border-3 border-blue-500 rounded-lg ${pointerEvents}`}
          style={{
            left: `${highlightRect.left - 8}px`,
            top: `${highlightRect.top - 8}px`,
            width: `${highlightRect.width + 16}px`,
            height: `${highlightRect.height + 16}px`,
            boxShadow: '0 0 20px rgba(59, 130, 246, 0.5)',
          }}
        />
      )}

      {/* Instruction bubble */}
      <TutorialBubble
        stepKey={`${activeTutorialId}:${tutorialStep}`}
        step={currentStep}
        stepNumber={tutorialStep + 1}
        totalSteps={tutorial.steps.length}
        actionCompleted={actionCompleted}
        isLastStep={isLastStep}
        highlightRect={highlightRect}
        blocksPage={blocksPage}
        onNext={handleNext}
        onSkip={handleSkip}
      />
    </>
  );
}

/** How often to look for what a step points at or waits for. */
const LOOK_AGAIN_MS = 250;
/** Widest the bubble gets; narrower on small screens. */
const BUBBLE_MAX_WIDTH = 400;
/**
 * Room a side must offer before the bubble is placed there: a worst case for a
 * 288px-wide bubble (header, title, a seven-line description, a two-line key
 * hint and 44px buttons, about 350px). It only CHOOSES the side. The bubble is
 * anchored to the edge facing its target and capped at the room it was given,
 * so it cannot overlap the target or leave the viewport whatever its real
 * height turns out to be; a longer one scrolls.
 */
const BUBBLE_HEIGHT_BUDGET = 380;
/** With less room than this on either side, the step shows as a centred card. */
const BUBBLE_MIN_HEIGHT = 160;
/** Minimum gap between the bubble and the viewport edge. */
const EDGE = 16;
/** Gap between the bubble and its target. */
const GAP = 16;

type TargetRect = Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right' | 'width' | 'height'>;

/**
 * Where the bubble goes, in viewport pixels. Exactly one vertical anchor is
 * set: `top` (bubble below or beside its target), `bottom` (bubble above its
 * target, so it grows upward away from it), or `centred` (no usable target).
 */
interface BubblePlacement {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
  centred?: true;
}

function placeBubble(
  rect: TargetRect | null,
  position: TutorialStep['targetPosition'],
  viewportW: number,
  viewportH: number,
): BubblePlacement {
  const width = Math.max(0, Math.min(BUBBLE_MAX_WIDTH, viewportW - 2 * EDGE));
  const clampLeft = (left: number) => Math.max(EDGE, Math.min(left, viewportW - width - EDGE));
  const centredCard: BubblePlacement = {
    left: clampLeft((viewportW - width) / 2),
    width,
    maxHeight: Math.max(0, viewportH - 2 * EDGE),
    centred: true,
  };

  if (!rect || !position) return centredCard;

  // Above or below the target, preferring `prefer`. The compact layout docks
  // the quick-start trigger at the bottom of the screen, so a 'bottom' step
  // has to be able to flip above it (#10171).
  const vertical = (prefer: 'above' | 'below'): BubblePlacement => {
    const roomAbove = rect.top - GAP - EDGE;
    const roomBelow = viewportH - rect.bottom - GAP - EDGE;
    const other = prefer === 'above' ? 'below' : 'above';
    const room = (side: 'above' | 'below') => (side === 'above' ? roomAbove : roomBelow);
    let side: 'above' | 'below';
    if (room(prefer) >= BUBBLE_HEIGHT_BUDGET) side = prefer;
    else if (room(other) >= BUBBLE_HEIGHT_BUDGET) side = other;
    else side = room(other) > room(prefer) ? other : prefer;

    if (room(side) < BUBBLE_MIN_HEIGHT) return centredCard;
    const left = clampLeft(rect.left + rect.width / 2 - width / 2);
    return side === 'above'
      ? { left, width, bottom: viewportH - rect.top + GAP, maxHeight: roomAbove }
      : { left, width, top: rect.bottom + GAP, maxHeight: roomBelow };
  };

  switch (position) {
    case 'top':
      return vertical('above');
    case 'bottom':
      return vertical('below');
    case 'left':
    case 'right': {
      const left = position === 'left' ? rect.left - GAP - width : rect.right + GAP;
      // No room beside the target (a phone, or a target near that edge):
      // clamping would slide the bubble back over it, so go below instead.
      if (left < EDGE || left + width > viewportW - EDGE) return vertical('below');
      const budget = Math.min(BUBBLE_HEIGHT_BUDGET, viewportH - 2 * EDGE);
      const top = Math.max(
        EDGE,
        Math.min(rect.top + rect.height / 2 - budget / 2, viewportH - EDGE - budget),
      );
      return { left, width, top, maxHeight: Math.max(0, viewportH - EDGE - top) };
    }
  }
}

/**
 * Input types that take no keys of their own: arrows and Escape are free there.
 * Exported so the test can hold its own literal list equal to this set.
 */
export const KEYLESS_INPUT_TYPES: ReadonlySet<string> = new Set([
  'button', 'submit', 'reset', 'checkbox', 'color', 'file', 'image',
]);

/**
 * ARIA widgets whose arrow keys ARE the interaction (WAI-ARIA APG): a slider
 * moves, a radio group or tab list changes selection, a tree or list moves
 * focus. The browser's own range and radio inputs behave the same way.
 * `application` is a surface that handles its own keys: the editor viewport
 * canvas (`CanvasArea.tsx`), where the engine steers with ArrowLeft/ArrowRight
 * in play mode (`engine/src/core/input.rs`) without consuming the event, so on
 * a "Press Stop" card steering would otherwise also step the tour.
 * Exported so the test can hold its own literal list equal to this set.
 */
export const ARROW_KEY_ROLES: ReadonlySet<string> = new Set([
  'slider', 'spinbutton', 'radio', 'radiogroup', 'tab', 'tablist', 'tree', 'treeitem',
  'listbox', 'option', 'menu', 'menubar', 'menuitem', 'menuitemradio', 'menuitemcheckbox',
  'grid', 'gridcell', 'combobox', 'application',
]);

/**
 * Does the focused element (or a surface it sits in) own this key? Then the
 * tour must not also act on it:
 * - a field the user types into owns every key;
 * - a range or radio input, or an arrow-driven ARIA widget, owns the arrows;
 * - anything inside ANOTHER dialog (the Export dialog a tour step points at)
 *   owns its keys, so Escape there closes that dialog and not the tour.
 */
function targetOwnsKey(target: EventTarget | null, key: string): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const dialog = target.closest('[role="dialog"],[role="alertdialog"]');
  if (dialog && !dialog.hasAttribute('data-tutorial-bubble')) return true;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  const isArrow = key === 'ArrowLeft' || key === 'ArrowRight';
  if (target instanceof HTMLInputElement) {
    if (target.type === 'range' || target.type === 'radio') return isArrow;
    return !KEYLESS_INPUT_TYPES.has(target.type);
  }
  if (isArrow) {
    const widget = target.closest('[role]');
    if (widget && ARROW_KEY_ROLES.has(widget.getAttribute('role') ?? '')) return true;
  }
  return false;
}

function subscribeToViewport(onChange: () => void) {
  window.addEventListener('resize', onChange, { passive: true });
  window.addEventListener('orientationchange', onChange);
  return () => {
    window.removeEventListener('resize', onChange);
    window.removeEventListener('orientationchange', onChange);
  };
}
const readViewportWidth = () => window.innerWidth;
const readViewportHeight = () => window.innerHeight;
const serverViewportWidth = () => 1024;
const serverViewportHeight = () => 768;

interface TutorialBubbleProps {
  /** Changes on every step of every tutorial; focus moves to Next when it does. */
  stepKey: string;
  step: TutorialStep;
  stepNumber: number;
  totalSteps: number;
  actionCompleted: boolean;
  isLastStep: boolean;
  highlightRect: DOMRect | null;
  /** The tutorial opts in to blocking and this step only points: the page behind is blocked and focus stays in the bubble. */
  blocksPage: boolean;
  onNext: () => void;
  onSkip: () => void;
}

/** Pointer events stopped before the page sees them while a step blocks it. */
const BLOCKED_POINTER_EVENTS = [
  'pointerdown',
  'pointerup',
  'mousedown',
  'mouseup',
  'click',
  'dblclick',
  'auxclick',
  'contextmenu',
] as const;

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function TutorialBubble({
  stepKey,
  step,
  stepNumber,
  totalSteps,
  actionCompleted,
  isLastStep,
  highlightRect,
  blocksPage,
  onNext,
  onSkip,
}: TutorialBubbleProps) {
  // Re-laid out on resize and rotation, including for untargeted cards, which
  // have no highlight listener to re-render them.
  const viewportW = useSyncExternalStore(subscribeToViewport, readViewportWidth, serverViewportWidth);
  const viewportH = useSyncExternalStore(subscribeToViewport, readViewportHeight, serverViewportHeight);
  const placement = useMemo(
    () => placeBubble(highlightRect, step.targetPosition, viewportW, viewportH),
    [highlightRect, step.targetPosition, viewportW, viewportH],
  );

  const titleId = useId();
  const bodyId = useId();
  const hintId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);

  // Give focus back to whatever had it before the tour (the Help button, when
  // started from the Help menu) once the tour ends. Declared before the effect
  // below so it records the opener before focus moves into the bubble.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  // Each step takes focus, so a keyboard or screen reader user lands in the
  // tour rather than on whatever launched it. A step waiting on an action has a
  // disabled Next, so the dialog itself takes focus instead.
  useEffect(() => {
    const next = nextRef.current;
    if (next && !next.disabled) next.focus();
    else dialogRef.current?.focus();
  }, [stepKey]);

  // A blocking step (see blocksPage above) blocks the page. The backdrop and ring already take
  // the pointer; this also covers a control stacked above them and the
  // keyboard. Anything aimed outside the bubble is stopped in the capture
  // phase, before React or the engine sees it: a click (including the one
  // Enter or Space synthesises on a focused button), and Tab, which cycles
  // through the bubble's own controls instead of walking onto the page.
  // Listeners are removed when the step changes or the tour ends, so the
  // opener-focus restore above is unaffected.
  useEffect(() => {
    if (!blocksPage) return;
    const inBubble = (target: EventTarget | null) =>
      target instanceof Node && !!dialogRef.current?.contains(target);

    const stopPointer = (e: Event) => {
      if (inBubble(e.target)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };

    const trapTab = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || e.altKey || e.ctrlKey || e.metaKey) return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const items = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
      e.preventDefault();
      if (items.length === 0) {
        dialog.focus();
        return;
      }
      const at = items.indexOf(document.activeElement as HTMLElement);
      const nextIndex =
        at === -1
          ? e.shiftKey ? items.length - 1 : 0
          : (at + (e.shiftKey ? -1 : 1) + items.length) % items.length;
      items[nextIndex]!.focus();
    };

    for (const type of BLOCKED_POINTER_EVENTS) window.addEventListener(type, stopPointer, true);
    window.addEventListener('keydown', trapTab, true);
    return () => {
      for (const type of BLOCKED_POINTER_EVENTS) window.removeEventListener(type, stopPointer, true);
      window.removeEventListener('keydown', trapTab, true);
    };
  }, [blocksPage]);

  const anchor = placement.centred
    ? { top: '50%', transform: 'translateY(-50%)' }
    : placement.bottom !== undefined
      ? { bottom: `${placement.bottom}px` }
      : { top: `${placement.top}px` };

  return (
    <div
      ref={dialogRef}
      data-testid="tutorial-bubble"
      role="dialog"
      data-tutorial-bubble=""
      aria-modal={blocksPage ? true : undefined}
      aria-labelledby={titleId}
      aria-describedby={`${bodyId} ${hintId}`}
      tabIndex={-1}
      className="fixed z-[102] overflow-y-auto rounded-lg border border-zinc-700 bg-zinc-900 p-4 shadow-2xl pointer-events-auto"
      style={{
        ...anchor,
        left: `${placement.left}px`,
        width: `${placement.width}px`,
        maxHeight: `${placement.maxHeight}px`,
      }}
    >
      {/* Announced on every step change; the first step is announced when focus enters the dialog. */}
      <p data-testid="tutorial-live" role="status" className="sr-only">
        {`Step ${stepNumber} of ${totalSteps}: ${step.title}. ${step.description}`}
      </p>

      {/* Header */}
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="flex h-6 w-6 items-center justify-center rounded-full bg-blue-600 text-xs font-bold text-white">
            {stepNumber}
          </div>
          <span className="text-xs text-zinc-400">
            Step {stepNumber} of {totalSteps}
          </span>
        </div>
        <button
          type="button"
          onClick={onSkip}
          aria-label="Skip tutorial"
          className="-my-2 -mr-2 flex min-h-11 min-w-11 items-center justify-center rounded text-zinc-400 hover:text-zinc-300 transition-colors"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      {/* Content */}
      <h3 id={titleId} className="mb-2 text-lg font-semibold text-zinc-100">{step.title}</h3>
      <p id={bodyId} className="mb-3 text-sm text-zinc-300">{step.description}</p>
      <p id={hintId} data-testid="tutorial-key-hint" className="mb-3 text-xs text-zinc-400">
        Keys: Right arrow for next, Left arrow for back, Esc to skip.
      </p>

      {/* Actions */}
      <div className="flex items-center justify-end gap-2">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onSkip}
            className="min-h-11 rounded bg-zinc-800 px-3 py-1.5 text-sm font-medium text-zinc-400 hover:text-zinc-200 transition-colors"
          >
            Skip Tutorial
          </button>
          <button
            ref={nextRef}
            type="button"
            onClick={onNext}
            disabled={!actionCompleted && !!step.actionRequired}
            className="flex min-h-11 items-center gap-1 rounded bg-blue-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {isLastStep ? (
              <>
                Complete
                <Trophy size={16} aria-hidden="true" />
              </>
            ) : (
              <>
                Next
                <ChevronRight size={16} aria-hidden="true" />
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
