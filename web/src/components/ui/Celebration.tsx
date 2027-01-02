'use client';

import { useEffect } from 'react';
import { Sparkles, X } from 'lucide-react';

export interface CelebrationProps {
  /** What is on show. Give it always, with null for nothing. */
  celebration: { id: string; title: string; message: string } | null;
  onDismiss: (id: string) => void;
}

const AUTO_DISMISS_MS = 5000;

/**
 * A small note at the lower edge when a milestone is reached. It goes by itself.
 *
 * It takes no key and lies under every dialog: in the middle and above them it covered "Play now"
 * of a first game, and took the Escape that was meant for a dialog or the game (#10811).
 *
 * The status element is always in the page, because screen readers say what is put into one that
 * they know, and often miss one that arrives with its text. The button is outside, so that it is
 * not read as part of the message.
 */
export function Celebration({ celebration, onDismiss }: CelebrationProps) {
  const id = celebration?.id;
  useEffect(() => {
    if (id === undefined) return;
    const timer = setTimeout(() => onDismiss(id), AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [id, onDismiss]);

  return (
    <div
      className={celebration
        ? 'fixed bottom-16 left-1/2 z-20 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 items-start gap-2 rounded-[var(--sf-radius-md)] border border-[var(--sf-border)] bg-[var(--sf-bg-elevated)] p-3 text-sm text-[var(--sf-text)] shadow-lg sm:max-w-sm'
        : 'sr-only'}
    >
      {celebration && <Sparkles size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--sf-accent)]" />}
      <div role="status">
        {celebration && (
          <>
            <p className="font-medium">{celebration.title}</p>
            <p className="mt-0.5 text-xs text-[var(--sf-text)]">{celebration.message}</p>
          </>
        )}
      </div>
      {celebration && (
        <button
          type="button"
          onClick={() => onDismiss(celebration.id)}
          aria-label="Close"
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded text-[var(--sf-text)] hover:bg-[var(--sf-bg-overlay)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sf-text)]"
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
