'use client';

import { useEffect, useState } from 'react';
import { Button, Dialog, InlineAlert, Z_INDEX } from '@spawnforge/ui';
import type { SetChoice, SetSource } from '@/lib/scenes/projectSet';
import { useProjectSetChoiceStore, type SetQuestion } from '@/stores/projectSetChoiceStore';

const WORDS: Record<SetSource, { it: string; confirm: string; second: string }> = {
  file: { it: 'file', confirm: 'Open the file', second: '(from the file)' },
  checkpoint: { it: 'checkpoint', confirm: 'Restore the checkpoint', second: '(from the checkpoint)' },
  recovery: { it: 'recovered copy', confirm: 'Recover', second: '(recovered)' },
};

const listNames = (names: string[]) => {
  const shown = names.slice(0, 5).map((name) => `"${name.slice(0, 40)}"`).join(', ');
  return names.length > 5 ? `${shown} and ${names.length - 5} more` : shown;
};

/** The question that `useProjectSetChoiceStore` asks. */
export function ProjectSetChoiceDialog() {
  const question = useProjectSetChoiceStore((s) => s.question);
  const answer = useProjectSetChoiceStore((s) => s.answer);
  const [choice, setChoice] = useState<SetChoice>('both');
  // Each question starts with the answer that loses nothing. The last words stay while it closes.
  const [asked, setAsked] = useState<SetQuestion | null>(null);
  if (question !== null && question !== asked) {
    setAsked(question);
    setChoice('both');
  }
  // Nobody is left to answer.
  useEffect(() => () => useProjectSetChoiceStore.getState().answer(null), []);

  const { source, names, overlaps, otherTheme } = question ?? asked ?? { source: 'file', names: [], overlaps: false, otherTheme: false };
  const { it, confirm, second } = WORDS[source];
  const choices: Array<{ value: SetChoice; label: string; detail: string }> = [
    {
      value: 'both',
      label: 'Keep both',
      detail: (names.length > 0
        ? `Adds ${names.length}: ${listNames(names)}. A version that differs from yours has "${second}" in its name.`
        : 'Adds nothing, because your project has all of them.')
        + (otherTheme ? ' Your project keeps its own theme.' : ''),
    },
    { value: 'project', label: 'Keep only the project\'s', detail: `Leaves out the ones in the ${it}.` },
    {
      value: 'incoming',
      label: `Use only the ${it}'s`,
      detail: `Removes the project's from every scene. This cannot be undone.${source === 'checkpoint' ? ' Choose this to go back to how they were.' : ''}`,
    },
  ];

  return (
    // Above the Scene Browser, which asks for checkpoints.
    <div className="relative" style={{ zIndex: Z_INDEX.tooltips }}>
      <Dialog
        open={question !== null}
        onClose={() => answer(null)}
        title={`This ${it} has other menus or conversations`}
        actions={(
          <>
            <Button variant="ghost" onClick={() => answer(null)}>Cancel</Button>
            <Button variant={choice === 'incoming' ? 'destructive' : 'default'} onClick={() => answer(choice)}>{confirm}</Button>
          </>
        )}
      >
        <fieldset className="space-y-3 text-sm">
          <legend className="mb-3">
            Menus, HUDs and conversations belong to the whole project. The ones in this {it} are different from yours.
          </legend>
          {choices.map(({ value, label, detail }) => (
            <label key={value} className="flex items-start gap-2">
              <input
                type="radio"
                name="project-set-choice"
                value={value}
                checked={choice === value}
                onChange={() => setChoice(value)}
                className="mt-1"
              />
              <span>
                <span className="block font-medium">{label}</span>{' '}
                <span className="block break-words text-xs text-[var(--sf-text-secondary)]">{detail}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {choice === 'both' && overlaps && (
          <InlineAlert variant="warning" className="mt-3">
            Two versions of a screen can show on top of each other. Delete one, or change &quot;Show in&quot;, in the UI Builder.
          </InlineAlert>
        )}
      </Dialog>
    </div>
  );
}
