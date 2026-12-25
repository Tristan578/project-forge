'use client';

import { useState } from 'react';
import { X } from 'lucide-react';
import { Button } from '@spawnforge/ui';
import { useEditorStore } from '@/stores/editorStore';
import { missingWayToWin } from '@/lib/gameParts/gameParts';
import { addWayToWin } from '@/lib/gameParts/gamePartActions';
import { plainReason, validateWinnability } from '@/lib/playMode/winnabilityValidator';
import { safeGetItem, safeSetItem } from '@/lib/storage/safeLocalStorage';
import { showError, showSuccess } from '@/lib/toast';

/** Answered once is answered for this project: that no goal is there, and that one is out of reach. */
const answeredKey = (projectId: string | null, hasGoal: boolean) =>
  `forge-no-way-to-win-answered:${projectId ?? 'local'}:${hasGoal ? 'unreachable' : 'none'}`;

/** Shown in Play when the player cannot reach an end of the game. It never blocks Play (#10668). */
export function NoWayToWinNote({ onDismiss }: { onDismiss: () => void }) {
  const setNoWayToWin = useEditorStore((s) => s.setNoWayToWin);
  const setCompletionMode = useEditorStore((s) => s.setCompletionMode);
  const projectId = useEditorStore((s) => s.projectId);
  // Parts are for 3D games so far.
  const canAdd = useEditorStore((s) => s.projectType !== '2d');
  // Read once: Play removes collected objects, and their components, from the scene.
  const [hasGoal] = useState(() => Object.values(useEditorStore.getState().allGameComponents)
    .some((components) => components.some(({ type }) => type === 'winCondition')));
  const [missing] = useState(() => missingWayToWin(useEditorStore.getState()));
  const [reason] = useState(() => {
    const { sceneGraph, allGameComponents } = useEditorStore.getState();
    return plainReason(validateWinnability(sceneGraph, allGameComponents, sceneGraph.completionMode));
  });
  const [key] = useState(() => answeredKey(projectId, hasGoal));
  const [wasAnswered] = useState(() => safeGetItem(key) !== null);
  const [busy, setBusy] = useState(false);

  const dismiss = () => {
    safeSetItem(key, '1');
    setNoWayToWin(false);
    onDismiss();
  };

  const handleAdd = async () => {
    setBusy(true);
    const result = await addWayToWin();
    if (result.ok) {
      safeSetItem(key, '1');
      setNoWayToWin(false);
      showSuccess(result.message);
    } else {
      setBusy(false);
      showError(result.error);
    }
  };

  const handleNoGoal = () => {
    setCompletionMode('sandbox');
    showSuccess('This game needs no goal now. To change that, open Scene Settings, Completion mode.');
    dismiss();
  };

  if (wasAnswered) return null;

  let offer = 'Add a goal';
  if (missing && !missing.needsGoal) offer = missing.needsPlayer ? 'Add a player' : 'Win by collecting all coins';

  return (
    <div
      role="status"
      className="absolute left-1/2 top-12 z-10 flex w-max max-w-[calc(100%-1rem)] -translate-x-1/2 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-[var(--sf-border)] bg-[var(--sf-bg-surface)] px-3 py-2 text-sm text-[var(--sf-text)] shadow-lg"
    >
      <span>{hasGoal ? `You can play, but you cannot win yet: ${reason}.` : 'You can play, but there is no way to win yet.'}</span>
      {canAdd && (
        <Button size="sm" className="shrink-0 whitespace-nowrap" onClick={handleAdd} disabled={busy}>{offer}</Button>
      )}
      {/* A goal that is there was meant, so it is not offered to go without. */}
      {!hasGoal && (
        <Button size="sm" variant="ghost" className="shrink-0 whitespace-nowrap" onClick={handleNoGoal} disabled={busy}>It needs no goal</Button>
      )}
      <button
        type="button"
        onClick={dismiss}
        aria-label="Close this note"
        className="rounded p-1 text-[var(--sf-text-secondary)] hover:text-[var(--sf-text)]"
      >
        <X size={14} />
      </button>
    </div>
  );
}
