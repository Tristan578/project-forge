'use client';

import { useState } from 'react';
import { X } from 'lucide-react';
import { Button } from '@spawnforge/ui';
import { useEditorStore } from '@/stores/editorStore';
import { missingWayToWin } from '@/lib/gameParts/gameParts';
import { addWayToWin } from '@/lib/gameParts/gamePartActions';
import { showError, showSuccess } from '@/lib/toast';

/** Shown in Play when the game has no end the player can reach. It never blocks Play (#10668). */
export function NoWayToWinNote({ onDismiss }: { onDismiss: () => void }) {
  const setNoWayToWin = useEditorStore((s) => s.setNoWayToWin);
  // Parts are for 3D games so far. In a 2D game the note only tells.
  const canAdd = useEditorStore((s) => s.projectType !== '2d');
  // Read once: Play removes collected coins from the scene, which would change the offer.
  const [missing] = useState(() => missingWayToWin(useEditorStore.getState()));
  const [busy, setBusy] = useState(false);

  const dismiss = () => {
    setNoWayToWin(false);
    onDismiss();
  };

  const handleAdd = async () => {
    setBusy(true);
    const result = await addWayToWin();
    if (result.ok) {
      setNoWayToWin(false);
      showSuccess(result.message);
    } else {
      setBusy(false);
      showError(result.error);
    }
  };

  let offer = 'Add a goal';
  if (missing && !missing.needsGoal) offer = missing.needsPlayer ? 'Add a player' : 'Win by collecting all coins';

  return (
    <div
      role="status"
      className="absolute left-1/2 top-12 z-10 flex max-w-[calc(100%-1rem)] -translate-x-1/2 items-center gap-3 rounded-lg border border-[var(--sf-border)] bg-[var(--sf-bg-surface)] px-3 py-2 text-sm text-[var(--sf-text)] shadow-lg"
    >
      <span>You can play, but there is no way to win yet.</span>
      {canAdd && (
        <Button size="sm" className="shrink-0 whitespace-nowrap" onClick={handleAdd} disabled={busy}>{offer}</Button>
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
