'use client';

import { Button } from '@spawnforge/ui';
import type { OpenDecision } from '@/lib/game-creation/briefSchema';
import { useBriefStore, type BriefEditResult } from '@/lib/game-creation/briefStore';
import { refusalOf, useBriefView } from './briefView';

/** What the assistant did not want to decide alone. An answer goes to the place in the brief that it is about. */
export function DecisionsSection({ decisions }: { decisions: readonly OpenDecision[] }) {
  const { goTo, idOf, say } = useBriefView();
  const { resolveDecision, dismissDecision } = useBriefStore.getState();
  const close = (result: BriefEditResult, done: string) => {
    const refusal = refusalOf(result);
    say(refusal ?? `${done} Undo asks again.`);
    // The question and its buttons are gone.
    if (refusal === null) goTo(decisions.length > 1 ? ['openDecisions'] : ['overview']);
  };
  return decisions.map(({ id, question, options }, index) => (
    <fieldset key={id} id={idOf(['openDecisions', index])} tabIndex={-1} className="min-w-0">
      <legend className="mb-2 text-sm text-[var(--sf-text)]">{question}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((option, at) => (
          <Button key={at} type="button" variant="outline" size="sm" onClick={() => close(resolveDecision(id, option), `Decided: ${option}.`)}>{option}</Button>
        ))}
        <Button type="button" variant="ghost" size="sm" onClick={() => close(dismissDecision(id), 'Left as it is.')}>Leave it as it is</Button>
      </div>
    </fieldset>
  ));
}
