import { useId, type ReactNode } from 'react';
import { cn } from '@spawnforge/ui';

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
export function Choice({ name, label, description, checked, disabled, onChoose, testId, picture }: ChoiceProps) {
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
