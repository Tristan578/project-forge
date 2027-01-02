import { useId, useLayoutEffect } from 'react';
import { create } from 'zustand';
import { useResponsiveLayout } from './useResponsiveLayout';

/** What opens by itself over the editor, the most important first. */
const ORDER = ['engine', 'crash', 'render', 'recovery', 'scene', 'remix', 'welcome', 'tutorial', 'celebration', 'toast', 'cookies', 'phone', 'checklist'] as const;
export type Message = (typeof ORDER)[number];

const useWaiting = create<Record<string, Message>>(() => ({}));

function firstWaiting(waiting: Record<string, Message>): string | undefined {
  for (const kind of ORDER) {
    const match = Object.entries(waiting).find(([, value]) => value === kind);
    if (match) return match[0];
  }
  return undefined;
}

/**
 * Whether a message may show. On a small screen they show one after the other (#10675), and a
 * dialog that the person opens is none of them.
 * @param wants Whether it has something to say.
 */
export function useMessageTurn(message: Message, wants: boolean): boolean {
  const id = useId();
  const isSmall = useResponsiveLayout().mode === 'compact';
  const isFirst = useWaiting((waiting) => firstWaiting(waiting) === id);
  useLayoutEffect(() => {
    if (!wants) return;
    // Registration belongs to the mounted instance, not to its message kind.
    // A gate that does not want a turn cannot hide or unregister its child.
    useWaiting.setState({ [id]: message });
    return () => useWaiting.setState((waiting) => {
      const next = { ...waiting };
      delete next[id];
      return next;
    }, true);
  }, [id, message, wants]);
  return wants && (isFirst || !isSmall);
}
