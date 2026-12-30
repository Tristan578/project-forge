import { useLayoutEffect } from 'react';
import { create } from 'zustand';
import { useResponsiveLayout } from './useResponsiveLayout';

/** What opens by itself over the editor, the most important first. */
const ORDER = ['engine', 'crash', 'render', 'recovery', 'scene', 'remix', 'welcome', 'tutorial', 'celebration', 'toast', 'cookies', 'phone', 'checklist'] as const;
export type Message = (typeof ORDER)[number];

const useWaiting = create<Partial<Record<Message, boolean>>>(() => ({}));

/**
 * Whether a message may show. On a small screen they show one after the other (#10675), and a
 * dialog that the person opens is none of them.
 * @param wants Whether it has something to say.
 */
export function useMessageTurn(message: Message, wants: boolean): boolean {
  const isSmall = useResponsiveLayout().mode === 'compact';
  const isFirst = useWaiting((waiting) => ORDER.find((one) => waiting[one]) === message);
  useLayoutEffect(() => {
    useWaiting.setState({ [message]: wants });
    return () => useWaiting.setState({ [message]: false });
  }, [message, wants]);
  return wants && (isFirst || !isSmall);
}
