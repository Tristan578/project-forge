'use client';

import { useState, useEffect, useRef } from 'react';
import { useDialogLayer } from '@spawnforge/ui';
import { Gamepad2, Zap, Crosshair, Puzzle, Compass, X, AlertTriangle, Loader2 } from 'lucide-react';
import { useEditorStore } from '@/stores/editorStore';
import { trackEvent, AnalyticsEvent } from '@/lib/analytics/posthog';
import { offerCustomizeWithAi } from '@/lib/chat/customizeWithAi';
import { sceneDispatchFailureMessage } from '@/lib/scenes/engineDispatchThrew';
import { describeNewSceneRefusal } from '@/lib/scenes/newSceneRefusal';
import type { TemplateRegistryEntry } from '@/data/templates';

interface TemplateGalleryProps {
  isOpen: boolean;
  onClose: () => void;
  /** A template is open now. Called before `onClose`. */
  onApplied?: () => void;
  /** Why the person is here. Shown until they choose something. */
  initialError?: string;
}

const ICON_MAP = {
  Gamepad2,
  Zap,
  Crosshair,
  Puzzle,
  Compass,
};

export function TemplateGallery({ isOpen, onClose, onApplied, initialError }: TemplateGalleryProps) {
  const [templates, setTemplates] = useState<TemplateRegistryEntry[]>([]);
  const [pendingTemplateId, setPendingTemplateId] = useState<string | null>(null);
  const [ownError, setError] = useState<string | null>(null);
  const [hasChosen, setHasChosen] = useState(false);
  const error = ownError ?? (hasChosen ? null : initialError ?? null);
  const loadTemplate = useEditorStore((s) => s.loadTemplate);
  const newScene = useEditorStore((s) => s.newScene);
  const newSceneRefusal = useEditorStore((s) => s.newSceneRefusal);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isOpen) {
      import('@/data/templates')
        .then(({ TEMPLATE_REGISTRY }) => {
          setTemplates(TEMPLATE_REGISTRY);
          // Clear any error from a previous failed load so a successful reopen
          // doesn't leave a stale banner up.
          setError(null);
        })
        .catch((err: unknown) => {
          // A failed chunk fetch (mid-session deploy, offline) previously only
          // logged: the gallery then showed just the Blank Project card with no
          // explanation. Surface it so the user knows to reopen and retry.
          console.error('Failed to load the template registry:', err);
          setError('Could not load templates. Close and reopen the gallery to try again.');
        });
    }
  }, [isOpen]);

  // Escape to close + focus trap
  const takesKey = useDialogLayer(isOpen);
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!takesKey(e)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Tab') {
        const dialog = dialogRef.current;
        if (!dialog) return;
        const focusable = dialog.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first) { e.preventDefault(); last.focus(); }
        } else {
          if (document.activeElement === last) { e.preventDefault(); first.focus(); }
        }
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose, takesKey]);

  // Auto-focus dialog on open
  useEffect(() => {
    if (isOpen) dialogRef.current?.focus();
  }, [isOpen]);

  const handleSelectTemplate = async (templateId: string | null) => {
    setHasChosen(true);
    if (templateId === null) {
      // Blank project. Firing GAME_CREATED and closing no matter what
      // `newScene()` returned reported a blank project the engine never
      // accepted — the same false success the template branch below guards
      // (#10056). But the boolean alone cannot carry that accusation: it is
      // ALSO false when there is no dispatcher yet, which is the ordinary cold
      // open (the engine mounts after the editor page). Treating that as a
      // refusal put an error on the gallery and trapped the user in it on the
      // one path that has nothing to go wrong. `newSceneRefusal()` is the
      // disambiguator — read synchronously, immediately after the call, so
      // nothing can have changed in between. Deferral: nothing was cleared and
      // nothing needed to be, the editor is already blank, so proceed. The
      // third reason — browser storage refused the registry write that
      // precedes the dispatch — is named as such, not as the engine's refusal
      // (#10202 review).
      let accepted: boolean;
      try {
        accepted = newScene();
      } catch (error) {
        // A THROWN `new_scene` is re-raised after the store has locked saving
        // (#10079, #10202): the outgoing scene may be half-despawned, so the
        // gallery stays open and says to reload — in the one sentence every
        // surface shows, narrowed to the engine throw by the helper; a plain
        // error (a storage write refused) is reported as what it is. Without
        // this catch the throw was an unhandled rejection (the card's
        // `onClick` drops this promise) and the gallery sat open, mute.
        setError(sceneDispatchFailureMessage('A new scene could not be created', error));
        return;
      }
      if (accepted === false) {
        const refusal = newSceneRefusal();
        if (refusal !== 'engine_not_attached') {
          setError(`${describeNewSceneRefusal(refusal)} Please try again.`);
          return;
        }
      }
      trackEvent(AnalyticsEvent.GAME_CREATED, { source: 'blank' });
      onClose();
      return;
    }

    // A template load can fail in ways that leave the editor empty: the engine
    // may not be attached yet, or it may accept the scene and never apply it.
    // Closing the dialog and firing TEMPLATE_USED / TEMPLATE_APPLIED regardless
    // told the user (and the funnel) that a game had been created when the
    // canvas was still blank. Stay open and say what went wrong instead.
    setPendingTemplateId(templateId);
    setError(null);
    const result = await loadTemplate(templateId);
    setPendingTemplateId(null);

    if (!result?.success) {
      setError(result?.error ?? `Could not load "${templateId}". Please try again.`);
      return;
    }

    trackEvent(AnalyticsEvent.TEMPLATE_USED, { templateId });
    trackEvent(AnalyticsEvent.TEMPLATE_APPLIED, { templateId, source: 'gallery' });
    // Offer to make the starter theirs via a pre-filled chat draft (#10172).
    // Only on success: the error branch above returned before this line.
    offerCustomizeWithAi(templates.find((t) => t.id === templateId)?.name ?? templateId);
    onApplied?.();
    onClose();
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="template-gallery-title"
        tabIndex={-1}
        className="mx-4 w-full max-w-4xl max-h-[90vh] overflow-auto rounded-lg border border-zinc-700 bg-zinc-900 p-6 shadow-2xl focus:outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-6 flex items-center justify-between">
          <div>
            <h2 id="template-gallery-title" className="text-xl font-semibold text-zinc-100">Choose a Template</h2>
            <p className="text-sm text-zinc-400">Start with a pre-built game or a blank project</p>
          </div>
          <button
            onClick={onClose}
            className="rounded p-2 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 transition-colors"
            aria-label="Close template gallery"
          >
            <X size={20} />
          </button>
        </div>

        {error !== null && (
          <div
            role="alert"
            className="mb-4 flex items-start gap-2 rounded border border-red-800 bg-red-950/60 p-3 text-sm text-red-200"
          >
            <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {/* Blank Project Card */}
          <TemplateCard
            id={null}
            name="Blank Project"
            description="Start with nothing in it, and build everything yourself"
            gradient="linear-gradient(135deg, #404040, #262626)"
            icon="Compass"
            accentColor="#606060"
            difficulty="beginner"
            entityCount={1}
            tags={['empty', 'custom']}
            onSelect={handleSelectTemplate}
            busy={false}
            disabled={pendingTemplateId !== null}
          />

          {/* Template Cards */}
          {templates.map((entry) => (
            <TemplateCard
              key={entry.id}
              id={entry.id}
              name={entry.name}
              description={entry.description}
              gradient={entry.thumbnail.gradient}
              icon={entry.thumbnail.icon}
              accentColor={entry.thumbnail.accentColor}
              difficulty={entry.difficulty}
              entityCount={entry.entityCount}
              tags={entry.tags}
              onSelect={handleSelectTemplate}
              busy={pendingTemplateId === entry.id}
              disabled={pendingTemplateId !== null}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

interface TemplateCardProps {
  id: string | null;
  name: string;
  description: string;
  gradient: string;
  icon: string;
  accentColor: string;
  difficulty: string;
  entityCount: number;
  tags: string[];
  onSelect: (id: string | null) => void;
  /** This card's template is the one currently being applied. */
  busy: boolean;
  /** Some template is being applied — a second click would race the first. */
  disabled: boolean;
}

function TemplateCard({
  id,
  name,
  description,
  gradient,
  icon,
  accentColor,
  difficulty,
  entityCount,
  tags,
  onSelect,
  busy,
  disabled,
}: TemplateCardProps) {
  const IconComponent = ICON_MAP[icon as keyof typeof ICON_MAP] || Compass;

  return (
    <button
      onClick={() => onSelect(id)}
      disabled={disabled}
      aria-busy={busy}
      className="group relative flex flex-col overflow-hidden rounded-lg border border-zinc-700 bg-zinc-800 text-left transition-all hover:scale-105 hover:border-zinc-600 hover:shadow-xl disabled:cursor-wait disabled:opacity-60 disabled:hover:scale-100"
      style={{
        borderColor: accentColor + '40',
      }}
    >
      {/* Gradient header */}
      <div
        className="flex h-24 items-center justify-center"
        style={{ background: gradient }}
      >
        {busy ? (
          <Loader2 size={48} className="animate-spin text-white drop-shadow-lg" aria-hidden="true" />
        ) : (
          <IconComponent size={48} className="text-white drop-shadow-lg" />
        )}
      </div>

      {/* Content */}
      <div className="flex-1 p-4">
        <h3 className="mb-1 text-base font-semibold text-zinc-100">{name}</h3>
        <p className="mb-3 line-clamp-2 text-xs text-zinc-400">{description}</p>

        <div className="flex items-center gap-2 text-xs text-zinc-400">
          <span className="rounded bg-zinc-700 px-2 py-0.5 capitalize">{difficulty}</span>
          <span>{entityCount} {entityCount === 1 ? 'object' : 'objects'}</span>
        </div>

        {/* Tags */}
        <div className="mt-2 flex flex-wrap gap-1">
          {tags.slice(0, 3).map((tag) => (
            <span
              key={tag}
              className="rounded bg-zinc-700/50 px-1.5 py-0.5 text-xs text-zinc-400"
            >
              {tag}
            </span>
          ))}
        </div>
      </div>

      {/* Hover overlay */}
      <div className="absolute inset-0 bg-gradient-to-t from-black/20 to-transparent opacity-0 transition-opacity group-hover:opacity-100" />
    </button>
  );
}
