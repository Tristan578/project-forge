'use client';

import { useEffect, useState } from 'react';
import { Button, Dialog } from '@spawnforge/ui';
import type { SetChoice } from '@/lib/scenes/projectSet';
import { useProjectSetChoiceStore } from '@/stores/projectSetChoiceStore';

const describeChoices = (source: 'file' | 'checkpoint'): Array<{ value: SetChoice; label: string; detail: string }> => [
  {
    value: 'both',
    label: 'Keep both',
    detail: `Adds what the ${source} has to your project. Nothing is lost. Where the two differ, the ${source}'s version gets "(from the ${source})" in its name.`,
  },
  { value: 'project', label: 'Keep only the project\'s', detail: `Leaves out the ones in the ${source}.` },
  {
    value: 'file',
    label: `Use only the ${source}'s`,
    detail: 'Removes the project\'s from every scene. This cannot be undone.',
  },
];

/** The question that `useProjectSetChoiceStore` asks. */
export function ProjectSetChoiceDialog() {
  const source = useProjectSetChoiceStore((s) => s.source);
  const answer = useProjectSetChoiceStore((s) => s.answer);
  // Nobody is left to answer.
  useEffect(() => () => useProjectSetChoiceStore.getState().answer(null), []);
  if (source === null) return null;
  return <Question key={source} source={source} answer={answer} />;
}

function Question({ source, answer }: { source: 'file' | 'checkpoint'; answer: (choice: SetChoice | null) => void }) {
  const [choice, setChoice] = useState<SetChoice>('both');
  return (
    <Dialog
      open
      onClose={() => answer(null)}
      title={`This ${source} has its own menus and conversations`}
      actions={(
        <>
          <Button variant="ghost" onClick={() => answer(null)}>Cancel</Button>
          <Button variant={choice === 'file' ? 'destructive' : 'default'} onClick={() => answer(choice)}>
            {source === 'file' ? 'Open the file' : 'Restore the checkpoint'}
          </Button>
        </>
      )}
    >
      <fieldset className="space-y-3 text-sm">
        <legend className="mb-3">
          Menus, HUDs and conversations belong to the whole project. Some in this {source} are different from yours.
        </legend>
        {describeChoices(source).map(({ value, label, detail }) => (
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
              <span className="block text-xs text-[var(--sf-text-secondary)]">{detail}</span>
            </span>
          </label>
        ))}
      </fieldset>
    </Dialog>
  );
}
