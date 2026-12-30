'use client';

/** The controls that the sections of the Game Brief panel are made of (#10177). */
import { useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { Input, Label, Select, Textarea, cn } from '@spawnforge/ui';
import type { BriefIssuePath } from '@/lib/game-creation/briefSchema';
import { useBriefStore, type BriefEditResult } from '@/lib/game-creation/briefStore';
import { refusalOf, useBriefView, wordsFor } from './briefView';

/** Makes a change to the brief, or says why not. */
export type Save<T> = (value: T) => BriefEditResult;

interface FieldProps {
  label: string;
  path: BriefIssuePath;
}

/** The problem that the brief has now at exactly this place. */
function useProblem(path: BriefIssuePath): string | null {
  const key = path.join('.');
  const issue = useBriefStore((s) => s.issues.find(({ path: at, severity }) => severity === 'error' && at.join('.') === key));
  return issue ? wordsFor(issue) : null;
}

const Problem = ({ id, children }: { id: string; children: string }) => (
  <p id={id} role="alert" className="border-l-2 border-[var(--sf-destructive)] pl-2 text-xs text-[var(--sf-text)]">{children}</p>
);

interface TextFieldProps extends FieldProps {
  value: string;
  /** Called when the author leaves the field or presses Enter. What it refuses stays in the field, with the reason. */
  save: Save<string>;
  multiline?: boolean;
}

export function TextField({ label, path, value, save, multiline = false }: TextFieldProps) {
  const id = useBriefView().idOf(path);
  const [draft, setDraft] = useState(value);
  const [refused, setRefused] = useState<string | null>(null);
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    // Changed somewhere else, by Undo for example.
    setShown(value);
    setDraft(value);
    setRefused(null);
  }
  const problem = useProblem(path);
  const error = refused ?? problem;
  const commit = () => {
    if (draft === value) return setRefused(null);
    const refusal = refusalOf(save(draft));
    setRefused(refusal !== null && draft.trim() === '' ? 'This cannot be empty.' : refusal);
  };
  const props = {
    id, value: draft, error: error !== null, 'aria-describedby': error === null ? undefined : `${id}-error`,
    onChange: ({ target }: { target: { value: string } }) => setDraft(target.value), onBlur: commit,
  };
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {multiline ? <Textarea {...props} /> : <Input {...props} onKeyDown={({ key }) => { if (key === 'Enter') commit(); }} />}
      {error !== null && <Problem id={`${id}-error`}>{error}</Problem>}
    </div>
  );
}

interface SelectFieldProps extends FieldProps {
  value: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  save: Save<string>;
}

export function SelectField({ label, path, value, options, save }: SelectFieldProps) {
  const { idOf, say } = useBriefView();
  const id = idOf(path);
  const problem = useProblem(path);
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select
        id={id} value={value} options={[...options]} aria-invalid={problem === null ? undefined : true}
        aria-describedby={problem === null ? undefined : `${id}-error`}
        onChange={({ target }) => say(refusalOf(save(target.value)) ?? '')}
      />
      {problem !== null && <Problem id={`${id}-error`}>{problem}</Problem>}
    </div>
  );
}

interface FoldProps {
  title: string;
  path: BriefIssuePath;
  /** Its id in the trail. */
  id: string;
  children: ReactNode;
}

/** A part that opens and closes. Only what is open is there, so that a large brief stays quick. */
export function Fold({ title, path, id, children }: FoldProps) {
  const { trail, idOf, toggle } = useBriefView();
  // Sections first, then their items, then the entities of a scene: 1, 2 and 4 parts of the path.
  const depth = path.length >> 1;
  const isOpen = trail[depth] === id;
  const Heading = depth === 0 ? 'h3' : depth === 1 ? 'h4' : 'h5';
  return (
    <>
      <Heading>
        <button
          type="button" id={idOf(path)} aria-expanded={isOpen} onClick={() => toggle(depth, id)}
          className={cn(
            'flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left text-sm text-[var(--sf-text)] sm:min-h-0',
            'hover:bg-[var(--sf-bg-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--sf-accent)]',
            depth === 0 && 'font-semibold',
          )}
        >
          <ChevronRight size={14} aria-hidden="true" className={cn('shrink-0 transition-transform', isOpen && 'rotate-90')} />
          <span className="min-w-0 break-words">{title}</span>
        </button>
      </Heading>
      {isOpen && <div className="space-y-4 px-3 pb-4 pt-1">{children}</div>}
    </>
  );
}
