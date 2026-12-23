'use client';

import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Button, Dialog, InlineAlert, Input, Label, Textarea, cn } from '@spawnforge/ui';
import { PlanningCost } from '@/components/onboarding/PlanningCost';
import { useFreshProfile, usePlanningAccess } from '@/hooks/usePlanningAccess';
import { QUICK_START_PROMPT_MAX } from '@/lib/game-creation/quickStart';
import { DEFAULT_PROJECT_NAME, nameFromDescription } from '@/lib/onboarding/projectName';
import type { ProjectStart } from '@/lib/onboarding/projectStart';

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
    button: 'Create and plan my game',
  },
  { kind: 'empty', label: 'Empty project', description: 'Open the editor with nothing in it, and build everything yourself.', button: 'Create' },
];

/** The longest name that the server takes. */
const NAME_MAX = 200;

interface ChoiceProps {
  name: string;
  label: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onChoose: () => void;
  testId: string;
}

/** One of several ways, as a radio button that can be hit anywhere on its card. */
function Choice({ name, label, description, checked, disabled, onChoose, testId }: ChoiceProps) {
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
  /** `null` until the person writes a name of their own. */
  const [ownName, setOwnName] = useState<string | null>(null);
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
  const { access } = usePlanningAccess();

  // The dialog moves focus to its first control in the next frame, unless it is inside by then.
  useEffect(() => {
    if (isOpen && initialKind === 'description') descriptionRef.current?.focus();
  }, [isOpen, initialKind]);

  const suggestedName = kind === 'description' ? nameFromDescription(description) : DEFAULT_PROJECT_NAME;
  const name = ownName ?? suggestedName;

  const start: ProjectStart | null =
    kind === 'empty' ? { kind }
      : kind === 'description' && description.trim() !== '' && access !== 'no' ? { kind, text: description.trim() }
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
            {creating ? 'Creating...' : WAYS.find((way) => way.kind === kind)?.button}
          </Button>
        </>
      }
    >
      <form id={`${id}-form`} onSubmit={submitForm} className="space-y-4">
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
            <Label htmlFor={`${id}-description`}>What is your game about?</Label>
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
          </div>
        )}

        <div className="space-y-2">
          <Label htmlFor={`${id}-name`}>Project name</Label>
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
