'use client';

import { useEffect } from 'react';
import { Sparkles, X } from 'lucide-react';

export interface CelebrationProps {
  title: string;
  message: string;
  onDismiss: () => void;
}

const AUTO_DISMISS_MS = 5000;

/**
 * A small note at the lower edge when a milestone is reached. It goes by itself.
 *
 * It takes no key and lies under every dialog: in the middle and above them it covered "Play now"
 * of a first game, and took the Escape that was meant for a dialog or the game (#10811).
 */
export function Celebration({ title, message, onDismiss }: CelebrationProps) {
  useEffect(() => {
    const timer = setTimeout(onDismiss, AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [onDismiss]);

  return (
    <div
      role="status"
      className="fixed bottom-16 left-1/2 z-20 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 items-start gap-2 rounded-[var(--sf-radius-md)] border border-[var(--sf-border)] bg-[var(--sf-bg-elevated)] p-3 text-sm text-[var(--sf-text)] shadow-lg sm:max-w-sm"
    >
      <Sparkles size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--sf-accent)]" />
      <div>
        <p className="font-medium">{title}</p>
        <p className="mt-0.5 text-xs text-[var(--sf-text-secondary)]">{message}</p>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Close"
        className="rounded p-1 text-[var(--sf-text-secondary)] hover:text-[var(--sf-text)]"
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
