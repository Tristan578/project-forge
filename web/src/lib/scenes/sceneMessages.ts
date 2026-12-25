/** Messages about scene data the editor could not read or save. */

import { dismissToast, showPersistentError } from '@/lib/toast';

/** The messages on screen. They stay until closed, so each is withdrawn once it stops being true. */
const shown = new Set<string>();

type SceneMessage = readonly [id: string, message: string];
/** While something is being read that may not be used, its messages wait here. */
let held: SceneMessage[] | null = null;

/**
 * Run `read` without showing its messages, for a file that is read before the person has
 * chosen whether to open it.
 * @returns What it returned, whether there were messages, and a function that shows the messages now. Showing them also
 *   takes back those about what was read before.
 */
export function holdSceneMessages<T>(read: () => T): { value: T; hasProblems: boolean; show: () => void } {
  const before = held;
  const messages: SceneMessage[] = [];
  held = messages;
  try {
    const value = read();
    return {
      value,
      hasProblems: messages.length > 0,
      show: () => {
        for (const id of ['game-ui-unreadable', 'dialogue-unreadable']) withdrawSceneMessage(id);
        for (const [id, message] of messages) showSceneMessage(id, message);
      },
    };
  } finally {
    held = before;
  }
}

/** Show a message that stays until it is closed or withdrawn. */
export function showSceneMessage(id: string, message: string): void {
  if (held) {
    held.push([id, message]);
    return;
  }
  shown.add(id);
  showPersistentError(message, { id });
}

/** Take a message back, if it was shown. */
export function withdrawSceneMessage(id: string): void {
  if (held) return;
  if (shown.delete(id)) dismissToast(id);
}
