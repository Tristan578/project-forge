'use client';

import type { GameBrief } from '@/lib/game-creation/briefSchema';
import { useBriefStore } from '@/lib/game-creation/briefStore';
import { TextField } from './BriefFields';

type Budgets = NonNullable<GameBrief['budgets']>;

const LIMITS: ReadonlyArray<{ key: keyof Budgets; label: string }> = [
  { key: 'tokenCeiling', label: 'Tokens to spend, at most' },
  { key: 'maxSystems', label: 'Systems, at most' },
  { key: 'maxScenes', label: 'Scenes, at most' },
  { key: 'maxEntities', label: 'Entities in all scenes, at most' },
  { key: 'maxAssets', label: 'Assets, at most' },
];

/** How big the author lets the game get. A build is refused while the brief is over a limit. */
export function LimitsSection({ budgets = {} }: { budgets: Budgets | undefined }) {
  const { setBudgets } = useBriefStore.getState();
  return (
    <>
      <p className="text-xs text-[var(--sf-text-secondary)]">Leave a field empty for no limit. Over a limit, the game is not built.</p>
      {LIMITS.map(({ key, label }) => (
        <TextField
          key={key} label={label} path={['budgets', key]} value={budgets[key]?.toString() ?? ''}
          save={(text) => setBudgets({ [key]: text.trim() === '' ? undefined : Number(text) })}
        />
      ))}
    </>
  );
}
