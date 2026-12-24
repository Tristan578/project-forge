'use client';

import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Button, Dialog, InlineAlert, Input, Label, Textarea, cn } from '@spawnforge/ui';
import { PlanningCost } from '@/components/onboarding/PlanningCost';
import { useFreshProfile, usePlanningAccess } from '@/hooks/usePlanningAccess';
import { QUICK_START_PROMPT_MAX } from '@/lib/game-creation/quickStart';
import { DEFAULT_PROJECT_NAME, nameFromDescription } from '@/lib/onboarding/projectName';
import { GAME_PLAN_TOKEN_COST } from '@/lib/tokens/pricing';
import { dimensionFromDescription } from '@/lib/onboarding/gameDimension';
import type { ProjectStart } from '@/lib/onboarding/projectStart';
import type { SceneProjectType } from '@/lib/scenes/sceneProjectType';
import type { TemplateRegistryEntry } from '@/data/templates';

export type StartKind = ProjectStart['kind'];

interface NewProjectDialogProps {
  isOpen: boolean;
  /** The way to start that is chosen when the dialog opens. */
  initialKind?: StartKind;
  onClose: () => void;
  /** Resolves to what went wrong, for the person, or to `null`. */
  onCreate: (name: string, start: ProjectStart) => Promise<string | null>;
}

const WAYS: ReadonlyArray<{ kind: StartKind; label: string; description: string; button: string }> = [
  {
    kind: 'description',
    label: 'Describe your game',
    description: 'Tell us your idea. AI plans the game, and builds it when you agree.',
    button: 'Create and plan',
  },
  {
    kind: 'template',
    label: 'Start from a template',
    description: 'Open a small finished game, and change it. It is free.',
    button: 'Create from template',
  },
  { kind: 'empty', label: 'Empty project', description: 'Open the editor with nothing in it, and build everything yourself.', button: 'Create' },
];

/** The longest name that the server takes. */
const NAME_MAX = 200;

/** How a game looks. The pictures are a level from the side, and a block with depth. */
const LOOKS: ReadonlyArray<{ projectType: SceneProjectType; label: string; description: string; picture: ReactNode }> = [
  {
    projectType: '2d',
    label: 'Flat (2D)',
    description: 'Seen from the side or from above, like a drawing.',
    picture: <path d="M3 28h34M20 18h14M7 28v-8h6v8M24.5 11a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0" />,
  },
  {
    projectType: '3d',
    label: 'With depth (3D)',
    description: 'A world that you can move around in and see from all sides.',
    picture: <path d="M20 3l13 7v13l-13 7-13-7V10zM7 10l13 7 13-7M20 17v13" />,
  },
];

interface ChoiceProps {
  name: string;
  label: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onChoose: () => void;
  testId: string;
  picture?: ReactNode;
}

/** One of several ways, as a radio button that can be hit anywhere on its card. */
function Choice({ name, label, description, checked, disabled, onChoose, testId, picture }: ChoiceProps) {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className={cn(
        'flex cursor-pointer items-start gap-3 rounded-[var(--sf-radius-md)] border bg-[var(--sf-bg-app)] p-3',
        'focus-within:ring-2 focus-within:ring-[var(--sf-accent)]',
        checked ? 'border-[var(--sf-accent)]' : 'border-[var(--sf-border)] hover:border-[var(--sf-text-muted)]',
        disabled && 'cursor-not-allowed opacity-60',
      )}
    >
      <input
        id={id}
        type="radio"
        name={name}
        checked={checked}
        disabled={disabled}
        onChange={onChoose}
        data-testid={testId}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-description`}
        className="mt-0.5 shrink-0 accent-[var(--sf-accent)] focus-visible:outline-none"
      />
      <span className="min-w-0">
        <span id={`${id}-label`} className="block text-sm font-medium text-[var(--sf-text)]">{label}</span>
        <span id={`${id}-description`} className="block text-xs text-[var(--sf-text-secondary)]">{description}</span>
      </span>
      {picture && (
        <svg viewBox="0 0 40 32" aria-hidden="true" className="ml-auto h-8 w-10 shrink-0 fill-none stroke-[var(--sf-text-secondary)] stroke-2">
          {picture}
        </svg>
      )}
    </label>
  );
}

/**
 * Starts a project (#10149, #10150). It stays mounted while it is closed, so that a long
 * description is still there after a click beside the dialog.
 */
export function NewProjectDialog({ isOpen, initialKind = 'description', onClose, onCreate }: NewProjectDialogProps) {
  const [kind, setKind] = useState<StartKind>(initialKind);
  const [description, setDescription] = useState('');
  /** `null` until the person chooses. Until then the description decides. */
  const [ownLook, setOwnLook] = useState<SceneProjectType | null>(null);
  /** `null` until the person writes a name of their own. */
  const [ownName, setOwnName] = useState<string | null>(null);
  const [templates, setTemplates] = useState<TemplateRegistryEntry[]>([]);
  const [templatesFailed, setTemplatesFailed] = useState(false);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const descriptionRef = useRef<HTMLTextAreaElement>(null);

  const [wasOpen, setWasOpen] = useState(isOpen);
  if (wasOpen !== isOpen) {
    setWasOpen(isOpen);
    if (isOpen) {
      setKind(initialKind);
      setError(null);
    }
  }

  useFreshProfile(isOpen);
  const { access, isTooShort, canHaveOwnKey } = usePlanningAccess();
  // Part of the button, because on a phone the text about it can be scrolled away.
  const price = kind === 'description' ? ` (${canHaveOwnKey ? 'up to ' : ''}${GAME_PLAN_TOKEN_COST} tokens)` : '';

  // The dialog moves focus to its first control in the next frame, unless it is inside by then.
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!isOpen) return;
    if (initialKind === 'description') descriptionRef.current?.focus();
    else formRef.current?.querySelector<HTMLInputElement>('input:checked')?.focus();
  }, [isOpen, initialKind]);

  const loadTemplates = useCallback(async () => {
    try {
      const { TEMPLATE_REGISTRY } = await import('@/data/templates');
      setTemplates(TEMPLATE_REGISTRY);
      setTemplatesFailed(false);
    } catch (err) {
      console.error('Failed to load the templates:', err);
      setTemplatesFailed(true);
    }
  }, []);
  const needsTemplates = isOpen && kind === 'template' && templates.length === 0;
  useEffect(() => {
    if (!needsTemplates) return;
    void (async () => { await loadTemplates(); })();
  }, [needsTemplates, loadTemplates]);

  // The first one is chosen until the person chooses.
  const template = templates.find((entry) => entry.id === templateId) ?? templates.at(0);

  const suggestedNames: Record<StartKind, string> = {
    description: nameFromDescription(description),
    template: template?.name ?? DEFAULT_PROJECT_NAME,
    empty: DEFAULT_PROJECT_NAME,
  };
  const name = ownName ?? suggestedNames[kind];

  const projectType = ownLook ?? dimensionFromDescription(description);

  const start: ProjectStart | null =
    kind === 'empty' ? { kind }
      : kind === 'description' && description.trim() !== '' && access !== 'no' && !isTooShort ? { kind, text: description.trim(), projectType }
        : kind === 'template' && template ? { kind, templateId: template.id }
          : null;
  const canCreate = start !== null && name.trim() !== '' && !creating;

  const handleClose = useCallback(() => {
    if (!creating) onClose();
  }, [creating, onClose]);

  const handleSubmit = async () => {
    if (!canCreate) return;
    setCreating(true);
    setError(null);
    try {
      const problem = await onCreate(name.trim(), start);
      if (problem !== null) {
        setError(problem);
        return;
      }
      setDescription('');
      setOwnLook(null);
      setOwnName(null);
      onClose();
    } catch (err) {
      console.error('Failed to create project:', err);
      setError('Failed to create project. Please try again.');
    } finally {
      setCreating(false);
    }
  };

  const submitForm = (event: FormEvent) => {
    event.preventDefault();
    void handleSubmit();
  };

  // Enter alone is a new line in the description.
  const submitFromDescription = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void handleSubmit();
    }
  };

  return (
    <Dialog
      open={isOpen}
      onClose={handleClose}
      title="New Project"
      className="max-w-[min(36rem,calc(100vw-2rem))]"
      actions={
        <>
          <Button variant="ghost" size="sm" onClick={handleClose} disabled={creating}>Cancel</Button>
          <Button type="submit" form={`${id}-form`} size="sm" disabled={!canCreate}>
            {creating ? 'Creating...' : `${WAYS.find((way) => way.kind === kind)?.button}${price}`}
          </Button>
        </>
      }
    >
      <form ref={formRef} id={`${id}-form`} onSubmit={submitForm} className="space-y-4">
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium text-[var(--sf-text)]">How do you want to start?</legend>
          {WAYS.map((way) => (
            <Choice
              key={way.kind}
              name={`${id}-kind`}
              label={way.label}
              description={way.description}
              checked={kind === way.kind}
              disabled={creating}
              onChoose={() => { setKind(way.kind); setError(null); }}
              testId={`new-project-start-${way.kind}`}
            />
          ))}
        </fieldset>

        {kind === 'description' && (
          <div className="space-y-2">
            <Label htmlFor={`${id}-description`} className="block">What is your game about?</Label>
            <Textarea
              ref={descriptionRef}
              id={`${id}-description`}
              rows={4}
              value={description}
              maxLength={QUICK_START_PROMPT_MAX}
              disabled={creating}
              onChange={(event) => setDescription(event.target.value)}
              onKeyDown={submitFromDescription}
              aria-describedby={`${id}-count ${id}-cost`}
              placeholder="A space platformer where you jump between asteroids and dodge lasers"
            />
            <p id={`${id}-count`} className="text-right text-xs text-[var(--sf-text-muted)]">
              {description.length} / {QUICK_START_PROMPT_MAX}
            </p>
            <PlanningCost id={`${id}-cost`} />
            <fieldset className="pt-2">
              <legend className="mb-2 text-sm font-medium text-[var(--sf-text)]">How should it look?</legend>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {LOOKS.map((look) => (
                  <Choice
                    key={look.projectType}
                    name={`${id}-look`}
                    label={look.label}
                    description={look.description}
                    picture={look.picture}
                    checked={projectType === look.projectType}
                    disabled={creating}
                    onChoose={() => setOwnLook(look.projectType)}
                    testId={`new-project-look-${look.projectType}`}
                  />
                ))}
              </div>
            </fieldset>
          </div>
        )}

        {kind === 'template' && (
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium text-[var(--sf-text)]">Which game?</legend>
            {templatesFailed ? (
              <InlineAlert variant="error">
                The templates could not be loaded. Check your connection.{' '}
                <button type="button" className="underline underline-offset-2" onClick={() => void loadTemplates()}>Try again</button>
              </InlineAlert>
            ) : templates.length === 0 && (
              <p role="status" className="text-xs text-[var(--sf-text-secondary)]">Loading templates...</p>
            )}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {templates.map((entry) => (
                <Choice
                  key={entry.id}
                  name={`${id}-template`}
                  label={entry.name}
                  description={`${entry.tags.includes('2d') ? '2D' : '3D'}. ${entry.description}`}
                  checked={entry.id === template?.id}
                  disabled={creating}
                  onChoose={() => setTemplateId(entry.id)}
                  testId={`new-project-template-${entry.id}`}
                />
              ))}
            </div>
          </fieldset>
        )}

        <div className="space-y-2">
          <Label htmlFor={`${id}-name`} className="block">Project name</Label>
          <Input
            id={`${id}-name`}
            value={name}
            maxLength={NAME_MAX}
            disabled={creating}
            onChange={(event) => setOwnName(event.target.value)}
          />
        </div>

        {error !== null && <InlineAlert variant="error">{error}</InlineAlert>}
      </form>
    </Dialog>
  );
}
