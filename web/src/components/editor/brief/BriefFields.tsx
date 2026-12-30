'use client';

/** The controls that the sections of the Game Brief panel are made of (#10177). */
import { useState, type ReactNode } from 'react';
import { ChevronRight, Plus, Trash2 } from 'lucide-react';
import { Button, Checkbox, Input, Label, Select, Textarea, cn } from '@spawnforge/ui';
import type { BriefList } from '@/lib/game-creation/briefOps';
import type { BriefIssuePath } from '@/lib/game-creation/briefSchema';
import { useBriefStore, type BriefEditResult } from '@/lib/game-creation/briefStore';
import { refusalOf, useBriefView, wordsFor } from './briefView';

/** `projectile_fire` as a person writes it. */
export const inWords = (value: string): string => (value.charAt(0).toUpperCase() + value.slice(1)).replaceAll('_', ' ');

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

interface CheckGroupProps<T extends string> extends FieldProps {
  chosen: readonly T[];
  offered: readonly T[];
  save: Save<T[]>;
}

/** Any number of values from a list. What was chosen first stays first. */
export function CheckGroup<T extends string>({ label, path, chosen, offered, save }: CheckGroupProps<T>) {
  const { idOf, say } = useBriefView();
  return (
    <fieldset id={idOf(path)} tabIndex={-1} className="min-w-0">
      <legend className="mb-1.5 text-sm font-medium leading-none text-[var(--sf-text)]">{label}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {offered.map((value) => (
          <Checkbox
            key={value} label={inWords(value)} checked={chosen.includes(value)}
            onChange={({ target }) => say(refusalOf(save(target.checked ? [...chosen, value] : chosen.filter((other) => other !== value))) ?? '')}
          />
        ))}
      </div>
    </fieldset>
  );
}

interface LineProps {
  /** The list that the line is in. */
  path: BriefIssuePath;
  removeLabel: string;
  remove: () => BriefEditResult;
  children: ReactNode;
}

/** One line of a list with its Remove button. After removing it, the focus goes to where a line is added. */
export function Line({ path, removeLabel, remove, children }: LineProps) {
  const { idOf, say } = useBriefView();
  return (
    <div className="flex items-end gap-2">
      <div className="min-w-0 flex-1">{children}</div>
      <Button
        type="button" variant="ghost" size="sm" className="min-w-11 sm:min-w-8" aria-label={removeLabel}
        onClick={() => {
          say(refusalOf(remove()) ?? 'Removed. Undo brings it back.');
          document.getElementById(`${idOf(path)}-new`)?.focus();
        }}
      >
        <Trash2 size={14} aria-hidden="true" />
      </Button>
    </div>
  );
}

/** Adds a line to a list. `add` answers why not, or `null`. */
export function AddLine({ label, path, add }: FieldProps & { add: (text: string) => string | null }) {
  const { idOf, say } = useBriefView();
  const [text, setText] = useState('');
  const id = `${idOf(path)}-new`;
  const submit = () => {
    if (text.trim() === '') return;
    const refusal = add(text.trim());
    say(refusal ?? `Added "${text.trim()}".`);
    if (refusal === null) setText('');
  };
  return (
    <div className="flex items-end gap-2">
      <div className="min-w-0 flex-1 space-y-1.5">
        <Label htmlFor={id}>{label}</Label>
        <Input
          id={id} value={text} onChange={({ target }) => setText(target.value)}
          onKeyDown={({ key }) => { if (key === 'Enter') submit(); }}
        />
      </div>
      <Button type="button" variant="outline" size="sm" onClick={submit} disabled={text.trim() === ''}>Add</Button>
    </div>
  );
}

interface TextListProps {
  /** What one line is called: "Constraint 1". */
  noun: string;
  path: BriefIssuePath;
  lines: readonly string[];
  /** Changes the line at `index`, which is `expected` now. `undefined` stands for no line, there or afterwards. */
  change: (index: number, expected: string | undefined, next: string | undefined) => BriefEditResult;
}

export function TextList({ noun, path, lines, change }: TextListProps) {
  const name = inWords(noun);
  return (
    <>
      {lines.map((line, index) => (
        <Line key={index} path={path} removeLabel={`Remove ${noun} ${index + 1}`} remove={() => change(index, line, undefined)}>
          <TextField label={`${name} ${index + 1}`} path={[...path, index]} value={line} save={(next) => change(index, line, next)} />
        </Line>
      ))}
      <AddLine label={`New ${noun}`} path={path} add={(text) => refusalOf(change(lines.length, undefined, text))} />
    </>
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

interface ItemsProps<T> {
  /** What one item is called: "Add system". */
  noun: string;
  list: BriefList;
  path: BriefIssuePath;
  items: readonly T[];
  titleOf: (item: T) => string;
  /** A new item. The author fills it in after it was added. */
  fresh: () => object;
  children: (item: T, path: BriefIssuePath, id: string) => ReactNode;
}

/** A list of systems, scenes or entities: one open at a time, with Add and Remove. */
export function Items<T extends { id?: string | undefined }>({ noun, list, path, items, titleOf, fresh, children }: ItemsProps<T>) {
  const { goTo, idOf, say } = useBriefView();
  const { addItem, removeItem, setLocked } = useBriefStore.getState();
  const locked = useBriefStore((s) => s.brief?.lockedIds) ?? [];
  // The lock of a scene holds for the entities in it.
  const byScene = typeof list !== 'string' && locked.includes(list.sceneId);
  const addId = `${idOf(path)}-add`;
  const add = () => {
    const refusal = refusalOf(addItem(list, fresh()));
    say(refusal ?? `The new ${noun} is open.`);
    if (refusal === null) goTo([...path, items.length]);
  };
  const remove = (item: T, id: string) => {
    const refusal = refusalOf(removeItem(list, id));
    if (refusal !== null) say(items.length === 1 ? `A brief needs at least one ${noun}.` : refusal);
    else say(`Removed ${titleOf(item)}. Undo brings it back.`);
    if (refusal === null) document.getElementById(addId)?.focus();
  };
  return (
    <>
      <ul className="divide-y divide-[var(--sf-border)] rounded-[var(--sf-radius-md)] border border-[var(--sf-border)] empty:hidden">
        {items.map((item, index) => {
          // The store gives every item an id.
          const id = item.id ?? String(index);
          const isLocked = byScene || locked.includes(id);
          return (
            <li key={id}>
              <Fold title={`${titleOf(item)}${isLocked ? ' (locked)' : ''}`} path={[...path, index]} id={id}>
                {children(item, [...path, index], id)}
                <Checkbox
                  label={`Keep the AI from changing this ${noun}${noun === 'scene' ? ' and what is in it' : ''}`}
                  checked={isLocked} disabled={byScene}
                  onChange={({ target }) => say(refusalOf(setLocked(id, target.checked)) ?? (target.checked ? 'Locked. You can still change it.' : 'Unlocked.'))}
                />
                <Button type="button" variant="ghost" size="sm" onClick={() => remove(item, id)}>
                  <Trash2 size={14} aria-hidden="true" /> Remove {noun}
                </Button>
              </Fold>
            </li>
          );
        })}
      </ul>
      <Button type="button" variant="outline" size="sm" id={addId} onClick={add}>
        <Plus size={14} aria-hidden="true" /> Add {noun}
      </Button>
    </>
  );
}
