/** Messages about scene data the editor could not read or save. */

import { dismissToast, showPersistentError } from '@/lib/toast';

/** The messages on screen. They stay until closed, so each is withdrawn once it stops being true. */
const shown = new Set<string>();

/** Show a message that stays until it is closed or withdrawn. */
export function showSceneMessage(id: string, message: string): void {
  shown.add(id);
  showPersistentError(message, { id });
}

/** Take a message back, if it was shown. */
export function withdrawSceneMessage(id: string): void {
  if (shown.delete(id)) dismissToast(id);
}
