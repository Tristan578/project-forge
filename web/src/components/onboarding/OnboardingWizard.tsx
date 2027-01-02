'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useScrollLock } from '@spawnforge/ui';
import { useDialogA11y } from '@/hooks/useDialogA11y';
import { MessageSquare, LayoutGrid, Plus, Compass, Lock, X } from 'lucide-react';
import { useOnboardingStore, type OnboardingPath } from '@/stores/onboardingStore';
import { useUserStore } from '@/stores/userStore';
import { useChatStore } from '@/stores/chatStore';
import { useEditorStore } from '@/stores/editorStore';
import type { TemplateLoadResult } from '@/stores/slices/sceneSlice';
import { trackEvent, AnalyticsEvent } from '@/lib/analytics/posthog';
import { TEMPLATE_REGISTRY } from '@/data/templates';
import { offerCustomizeWithAi } from '@/lib/chat/customizeWithAi';

export interface OnboardingWizardProps {
  /**
   * The user finished onboarding on the spot: blank canvas, tour, a template
   * that loaded, or a dismissal. The caller (OnboardingGate) is the ONE writer
   * of the completed flag; this wizard never marks onboarding complete itself
   * (#6831).
   */
  onComplete: () => void;
  /**
   * Opens the quick-start dialog (PF-1215). The "Build with AI" path used to do
   * nothing but switch the right panel to chat and hope the user typed something
   * the intent classifier recognised; it now hands the user the real control.
   *
   * Picking AI does NOT call `onComplete` when this is provided: onboarding is
   * complete only once the AI run produces a game, and a run that fails or is
   * abandoned brings the wizard back (owner decision on #6831). The caller
   * decides that. Optional so the wizard still renders standalone in tests and
   * stories, where the AI path falls back to `onComplete`.
   */
  onStartAi?: () => void;
}

interface PathCard {
  id: OnboardingPath;
  label: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  requiresAI?: boolean;
}

const PATH_CARDS: PathCard[] = [
  {
    id: 'ai',
    label: 'Build with AI',
    description: 'Describe your game and AI builds it',
    icon: MessageSquare,
    requiresAI: true,
  },
  {
    id: 'template',
    label: 'Start from Template',
    description: 'Pick a starter game and customize it',
    icon: LayoutGrid,
  },
  {
    id: 'blank',
    label: 'Blank Canvas',
    description: 'Start from scratch with an empty scene',
    icon: Plus,
  },
  {
    id: 'tour',
    label: 'Take a Tour',
    description: 'Learn the editor step by step',
    icon: Compass,
  },
];

/** Shown when `loadTemplate` throws rather than reporting a failure. */
const GENERIC_TEMPLATE_ERROR = 'Could not load that template. Please try again.';

export function OnboardingWizard({ onComplete, onStartAi }: OnboardingWizardProps) {
  const selectPath = useOnboardingStore((s) => s.selectPath);
  const startTutorial = useOnboardingStore((s) => s.startTutorial);
  // Select the RESULT, not the function. `canUseAI` is a stable store action,
  // so selecting it never re-rendered the wizard when `tier`, `activeFeatures`
  // or `profileLoaded` changed; the profile arrives in an EditorLayout effect
  // AFTER the render that mounts this wizard, so a paying user saw the locked
  // "Upgrade to unlock AI" card until some unrelated re-render (#10156).
  // Zustand compares the selected boolean, so this re-renders exactly when the
  // verdict flips.
  const isAIEnabled = useUserStore((s) => s.canUseAI());
  const profileLoaded = useUserStore((s) => s.profileLoaded);
  const setRightPanelTab = useChatStore((s) => s.setRightPanelTab);

  const [showTemplates, setShowTemplates] = useState(false);
  const [loadingTemplate, setLoadingTemplate] = useState<string | null>(null);
  const [templateError, setTemplateError] = useState<string | null>(null);
  // A template load is asynchronous and the store does not cancel it, so a
  // result can land after the user has left this screen. Two guards: every
  // exit (Back, Escape, the X) is inert while a load is pending, and a result
  // that arrives after unmount is dropped rather than completing onboarding a
  // second time on top of whatever path replaced it.
  const templateLoading = loadingTemplate !== null;
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Escape dismisses the wizard (goes to blank path). The wizard itself takes the
  // focus, not its first control: that one dismisses it.
  const handleEscape = useCallback(() => {
    if (!templateLoading) onComplete();
  }, [onComplete, templateLoading]);
  const dialogRef = useDialogA11y(handleEscape, { initialFocus: 'dialog' });
  useScrollLock(true);

  const handleSelectPath = useCallback(
    (path: OnboardingPath) => {
      selectPath(path);

      if (path === 'ai') {
        setRightPanelTab('chat');
        if (onStartAi) onStartAi();
        else onComplete();
        return;
      }

      if (path === 'blank') {
        onComplete();
        return;
      }

      if (path === 'tour') {
        startTutorial('first-scene');
        onComplete();
        return;
      }

      if (path === 'template') {
        setShowTemplates(true);
        return;
      }
    },
    [selectPath, setRightPanelTab, startTutorial, onComplete, onStartAi]
  );

  // Load the chosen template through the store, and complete onboarding only
  // once it has landed. This used to be a no-op that completed onboarding and
  // returned: a user who picked "Platformer" got a blank scene (#10156).
  //
  // Ordering matters: `onComplete()` makes OnboardingGate unmount this
  // wizard, so it must come AFTER the load settles or a failure has nowhere to
  // show. On failure the wizard stays up, says what went wrong, and re-enables
  // the cards. The analytics pair mirrors TemplateGallery, with this surface
  // as the source.
  const handleTemplateChosen = useCallback(
    async (templateId: string) => {
      setLoadingTemplate(templateId);
      setTemplateError(null);
      let result: TemplateLoadResult;
      try {
        result = await useEditorStore.getState().loadTemplate(templateId);
      } catch {
        result = { success: false, error: GENERIC_TEMPLATE_ERROR };
      }
      if (!mountedRef.current) return;
      setLoadingTemplate(null);
      if (!result.success) {
        setTemplateError(result.error);
        return;
      }
      // Offer to make the starter theirs via a pre-filled chat draft (#10172).
      // Only on success: a failed load has nothing to customise.
      offerCustomizeWithAi(TEMPLATE_REGISTRY.find((t) => t.id === templateId)?.name ?? templateId);

      trackEvent(AnalyticsEvent.TEMPLATE_USED, { templateId });
      trackEvent(AnalyticsEvent.TEMPLATE_APPLIED, { templateId, source: 'onboarding' });
      onComplete();
    },
    [onComplete]
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-wizard-title"
      className="fixed inset-0 z-[65] flex items-center justify-center bg-[color-mix(in_srgb,var(--sf-bg-app)_70%,transparent)] p-4"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="w-full max-w-2xl rounded-xl border border-[var(--sf-border-strong)] bg-[var(--sf-bg-surface)] shadow-2xl outline-none"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--sf-border)] px-6 py-5">
          <div>
            <h2 id="onboarding-wizard-title" className="text-xl font-bold text-[var(--sf-text)]">
              Welcome to SpawnForge
            </h2>
            <p className="mt-0.5 text-sm text-[var(--sf-text-secondary)]">
              How would you like to start?
            </p>
          </div>
          <button
            onClick={onComplete}
            disabled={templateLoading}
            className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded text-[var(--sf-text-secondary)] transition-colors hover:bg-[var(--sf-bg-elevated)] hover:text-[var(--sf-text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sf-text)] disabled:cursor-wait disabled:hover:bg-transparent"
            aria-label="Dismiss and start with blank canvas"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6">
          {!showTemplates ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {PATH_CARDS.map((card) => {
                const Icon = card.icon;

                // Until the profile has resolved the verdict is unknown: the
                // store starts at tier 'starter', so rendering the locked card
                // here would be a false upsell for a paying user, and an
                // enabled button would be a false offer for a starter. Neither
                // the link nor the button, until the answer is in.
                if (card.requiresAI && !profileLoaded) {
                  return (
                    <div
                      key={card.id}
                      data-testid={`path-card-${card.id}`}
                      className="relative flex flex-col rounded-lg border border-[var(--sf-border)] bg-[var(--sf-bg-app)] p-5"
                      aria-busy="true"
                      aria-disabled="true"
                    >
                      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-lg bg-[var(--sf-bg-elevated)]">
                        <Icon className="h-6 w-6 text-[var(--sf-text-secondary)]" />
                      </div>
                      <h3 className="mb-1 font-semibold text-[var(--sf-text)]">{card.label}</h3>
                      <p className="text-sm text-[var(--sf-text-secondary)]">{card.description}</p>
                      <p className="mt-3 text-xs text-[var(--sf-text-secondary)]">Checking your plan…</p>
                    </div>
                  );
                }

                const locked = card.requiresAI && !isAIEnabled;

                if (locked) {
                  return (
                    <div
                      key={card.id}
                      data-testid={`path-card-${card.id}`}
                      className="relative flex cursor-not-allowed flex-col rounded-lg border border-[var(--sf-border)] bg-[var(--sf-bg-app)] p-5"
                      aria-disabled="true"
                    >
                      {/* Lock badge */}
                      <div className="absolute right-3 top-3 flex items-center gap-1 rounded-full bg-[var(--sf-bg-elevated)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--sf-text)]">
                        <Lock className="h-2.5 w-2.5" />
                        <span>Upgrade</span>
                      </div>

                      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-lg bg-[var(--sf-bg-elevated)]">
                        <Icon className="h-6 w-6 text-[var(--sf-text-secondary)]" />
                      </div>
                      <h3 className="mb-1 font-semibold text-[var(--sf-text)]">{card.label}</h3>
                      <p className="text-sm text-[var(--sf-text-secondary)]">{card.description}</p>
                      <a
                        href="/pricing"
                        className="mt-3 text-xs text-[var(--sf-accent)] hover:underline"
                        aria-label="Upgrade to unlock AI features"
                        onClick={(e) => e.stopPropagation()}
                      >
                        Upgrade to unlock AI
                      </a>
                    </div>
                  );
                }

                return (
                  <button
                    key={card.id}
                    data-testid={`path-card-${card.id}`}
                    onClick={() => handleSelectPath(card.id)}
                    className="flex flex-col rounded-lg border border-[var(--sf-border)] bg-[var(--sf-bg-app)] p-5 text-left transition-all duration-150 hover:border-[var(--sf-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--sf-accent)]"
                  >
                    <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-lg bg-[var(--sf-accent-hover)]">
                      <Icon className="h-6 w-6 text-[var(--sf-on-accent)]" />
                    </div>
                    <h3 className="mb-1 font-semibold text-[var(--sf-text)]">{card.label}</h3>
                    <p className="text-sm text-[var(--sf-text-secondary)]">{card.description}</p>
                  </button>
                );
              })}
            </div>
          ) : (
            <TemplateSelector
              onSelect={handleTemplateChosen}
              onBack={() => {
                setShowTemplates(false);
                // A stale error must not greet the user when the selector is
                // reopened; it described a load that is no longer on screen.
                setTemplateError(null);
              }}
              loadingId={loadingTemplate}
              error={templateError}
            />
          )}
        </div>
      </div>
    </div>
  );
}

// ---- Inline template selector ----

interface TemplateSelectorProps {
  onSelect: (templateId: string) => Promise<void>;
  onBack: () => void;
  loadingId: string | null;
  /** The last failed load's message; cleared when a new load starts. */
  error: string | null;
}

interface TemplateOption {
  id: string;
  label: string;
  description: string;
  /** Difficulty only. The 2D/3D tag is read from the registry, see below. */
  level: string;
}

const TEMPLATES: TemplateOption[] = [
  {
    id: 'platformer',
    label: 'Platformer',
    description: 'Jump, run, collect coins — classic side-scrolling action',
    level: 'beginner',
  },
  {
    id: 'runner',
    label: 'Runner',
    description: 'Endless runner with obstacles and power-ups',
    level: 'beginner',
  },
  {
    id: 'shooter',
    label: 'Shooter',
    description: 'Arena shooter with enemies and projectiles',
    level: 'intermediate',
  },
  {
    id: 'puzzle',
    label: 'Puzzle',
    description: 'Push crates, flip switches, solve levels',
    level: 'beginner',
  },
  {
    id: 'explorer',
    label: 'Explorer',
    description: 'Open-world adventure and discovery',
    level: 'intermediate',
  },
];

/**
 * The dimension tag comes from the registry entry the id resolves to, never
 * from a literal here: `platformer` and `runner` were hand-tagged '2D' while
 * the registry lists them as 3D games (#10156). A template the registry does
 * not know gets no dimension tag rather than a guessed one.
 */
export function templateDimension(templateId: string): '2D' | '3D' | null {
  const tags = TEMPLATE_REGISTRY.find((entry) => entry.id === templateId)?.tags ?? [];
  if (tags.includes('3d')) return '3D';
  if (tags.includes('2d')) return '2D';
  return null;
}

function TemplateSelector({ onSelect, onBack, loadingId, error }: TemplateSelectorProps) {
  return (
    <div>
      <div className="mb-4 flex items-center gap-3">
        <button
          onClick={onBack}
          disabled={loadingId !== null}
          className="text-sm text-[var(--sf-text-secondary)] transition-colors hover:text-[var(--sf-text)] disabled:cursor-wait disabled:hover:text-[var(--sf-text-secondary)]"
          aria-label="Back to path selection"
        >
          Back
        </button>
        <h3 className="text-sm font-semibold text-[var(--sf-text)]">Choose a starter template</h3>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-3 rounded-lg border border-[var(--sf-destructive)] bg-[color-mix(in_srgb,var(--sf-destructive)_12%,transparent)] px-3 py-2 text-xs text-[var(--sf-text)]"
        >
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {TEMPLATES.map((tpl) => {
          const tags = [templateDimension(tpl.id), tpl.level].filter((t): t is string => t !== null);
          return (
            <button
              key={tpl.id}
              data-testid={`template-card-${tpl.id}`}
              onClick={() => onSelect(tpl.id)}
              disabled={loadingId !== null}
              className="flex flex-col rounded-lg border border-[var(--sf-border)] bg-[var(--sf-bg-app)] p-4 text-left transition-all duration-150 hover:border-[var(--sf-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--sf-accent)] disabled:cursor-wait disabled:hover:border-[var(--sf-border)]"
            >
              <div className="mb-2 flex items-center justify-between">
                <span className="font-semibold text-[var(--sf-text)]">{tpl.label}</span>
                <div className="flex gap-1">
                  {tags.map((tag) => (
                    <span
                      key={tag}
                      className="rounded-full bg-[var(--sf-bg-elevated)] px-2 py-0.5 text-[10px] font-medium text-[var(--sf-text)]"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              </div>
              <p className="text-xs text-[var(--sf-text-secondary)]">{tpl.description}</p>
              {loadingId === tpl.id && (
                <span className="mt-2 text-xs text-[var(--sf-accent)]">Loading...</span>
              )}
            </button>
          );
        })}
      </div>

      <p className="mt-4 text-center text-xs text-[var(--sf-text-secondary)]">
        All templates are fully customizable. Your game, your rules.
      </p>
    </div>
  );
}
