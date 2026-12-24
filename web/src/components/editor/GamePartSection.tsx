'use client';

import { useState } from 'react';
import { Coins, Flag, Ghost, Square, User, Ban, type LucideIcon } from 'lucide-react';
import { cn } from '@spawnforge/ui';
import { useEditorStore } from '@/stores/editorStore';
import { ownEntry } from '@/lib/chat/handlers/types';
import { GAME_PARTS, GAME_PART_INFO, partOf, type GamePart } from '@/lib/gameParts/gameParts';
import { setGamePart } from '@/lib/gameParts/gamePartActions';
import { showError, showSuccess } from '@/lib/toast';
import type { GameComponentData } from '@/stores/slices/types';

export const GAME_PART_ICONS: Readonly<Record<GamePart, LucideIcon>> = {
  player: User, coin: Coins, enemy: Ghost, goal: Flag, ground: Square,
};

const NONE: readonly GameComponentData[] = [];

/** "What does this do?": one choice gives the selected object everything it needs (#10667). */
export function GamePartSection({ entityId }: { entityId: string }) {
  const components = useEditorStore((s) => ownEntry(s.allGameComponents, entityId) ?? NONE);
  const physics = useEditorStore((s) => s.primaryPhysics);
  const physicsEnabled = useEditorStore((s) => s.physicsEnabled);
  const [pending, setPending] = useState<GamePart | 'none' | null>(null);
  const current = partOf(entityId, components, { data: physics, enabled: physicsEnabled });

  const choose = async (part: GamePart | null) => {
    setPending(part ?? 'none');
    const result = await setGamePart(entityId, part);
    setPending(null);
    if (result.ok) showSuccess(result.message);
    else showError(result.error);
  };

  const choices = [
    ...GAME_PARTS.map((part) => ({ part, Icon: GAME_PART_ICONS[part], ...GAME_PART_INFO[part] })),
    { part: null, Icon: Ban, label: 'Nothing special', description: 'It is just there to look at.' },
  ];

  return (
    <fieldset className="mb-4" disabled={pending !== null}>
      <legend className="mb-2 text-sm font-semibold text-[var(--sf-text)]">What does this do?</legend>
      <div className="grid grid-cols-2 gap-1.5">
        {choices.map(({ part, Icon, label, description }) => {
          const isActive = pending === null ? current === part : pending === (part ?? 'none');
          return (
            <button
              key={label}
              type="button"
              aria-pressed={isActive}
              onClick={() => void choose(part)}
              className={cn(
                'flex min-h-11 flex-col items-start gap-0.5 rounded border px-2 py-1.5 text-left',
                isActive
                  ? 'border-[var(--sf-accent)] bg-[var(--sf-bg-elevated)]'
                  : 'border-[var(--sf-border)] hover:bg-[var(--sf-bg-elevated)]',
              )}
            >
              <span className="flex items-center gap-1.5 text-xs font-medium text-[var(--sf-text)]">
                <Icon size={14} aria-hidden="true" />{label}
              </span>
              <span className="text-xs text-[var(--sf-text-secondary)]">{description}</span>
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}
