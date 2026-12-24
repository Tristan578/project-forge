'use client';

import { useState } from 'react';
import { Play, X } from 'lucide-react';
import { Button } from '@spawnforge/ui';
import { useEditorStore } from '@/stores/editorStore';
import { requiresWinCondition } from '@/lib/playMode/completionMode';
import { GAME_PART_INFO, missingWayToWin, type GamePart } from '@/lib/gameParts/gameParts';
import { addGamePart } from '@/lib/gameParts/gamePartActions';
import { hasCelebrated } from '@/lib/celebrations/milestones';
import { safeGetItem, safeSetItem } from '@/lib/storage/safeLocalStorage';
import { showError } from '@/lib/toast';
import { GAME_PART_ICONS } from './GamePartSection';

export const START_HINT_DISMISSED_KEY = 'forge-start-hint-dismissed';

/** One step at a time from an empty scene to the first Play (#10674). */
export function StartHint() {
  const sceneGraph = useEditorStore((s) => s.sceneGraph);
  const allGameComponents = useEditorStore((s) => s.allGameComponents);
  const projectType = useEditorStore((s) => s.projectType);
  const play = useEditorStore((s) => s.play);
  const [dismissed, setDismissed] = useState(() => safeGetItem(START_HINT_DISMISSED_KEY) !== null);

  if (dismissed || projectType === '2d' || !requiresWinCondition(sceneGraph.completionMode)) return null;
  const missing = missingWayToWin({ sceneGraph, allGameComponents });
  if (!missing && hasCelebrated('FIRST_PLAY')) return null;

  const step: { text: string; parts: GamePart[]; canPlay?: true } =
    missing?.needsPlayer ? { text: 'Start here: add a player.', parts: ['player'] }
      : missing ? { text: 'Now add a coin to collect, or a goal to reach.', parts: ['coin', 'goal'] }
        : { text: 'Add more, or press Play and use the arrow keys.', parts: ['coin'], canPlay: true };

  const add = async (part: GamePart) => {
    const result = await addGamePart(part);
    if (!result.ok) showError(result.error);
  };

  return (
    <div
      role="status"
      className="absolute left-1/2 top-12 z-10 flex w-max max-w-[calc(100%-1rem)] -translate-x-1/2 flex-wrap items-center gap-2 rounded-lg border border-[var(--sf-border)] bg-[var(--sf-bg-surface)] px-3 py-2 text-sm text-[var(--sf-text)] shadow-lg"
    >
      <span>{step.text}</span>
      {step.parts.map((part) => {
        const Icon = GAME_PART_ICONS[part];
        return (
          <Button key={part} size="sm" variant={step.canPlay ? 'outline' : 'default'} onClick={() => void add(part)}>
            <Icon size={14} aria-hidden="true" />{GAME_PART_INFO[part].label}
          </Button>
        );
      })}
      {step.canPlay && (
        <Button size="sm" onClick={play}><Play size={14} aria-hidden="true" />Play now</Button>
      )}
      <button
        type="button"
        aria-label="Close this hint"
        onClick={() => {
          safeSetItem(START_HINT_DISMISSED_KEY, '1');
          setDismissed(true);
        }}
        className="rounded p-1 text-[var(--sf-text-secondary)] hover:text-[var(--sf-text)]"
      >
        <X size={14} />
      </button>
    </div>
  );
}
