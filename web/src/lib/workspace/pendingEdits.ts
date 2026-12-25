/**
 * Applies what the author is still typing before something uses the scene.
 *
 * Most fields apply their value when they lose the focus. A shortcut leaves the focus
 * where it is, so Ctrl+S saved, and Ctrl+P played, the scene without the last value
 * (#10643). This file does not import the store, because the store uses it.
 */
import { engineCaughtUp } from '@/lib/engine/engineAnswers';
import { showInfo } from '@/lib/toast';

/**
 * Sent before the scene is saved, played or left. An editor with a draft of its own, or
 * with a change that it sends later, sends it now and calls `preventDefault()`.
 */
export const COMMIT_EDITS_EVENT = 'forge:commit-edits';

const FIELD_SELECTOR = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';
const OUTSIDE_THE_SCENE = '[role="dialog"], [role="alertdialog"], [data-chat-panel]';

/** Whether a key press belongs to a dialog or to the chat, and not to the scene. */
export function isOutsideTheScene(target: EventTarget | null): boolean {
  if (document.querySelector('[aria-modal="true"]')) return true;
  return target instanceof Element && target.closest(OUTSIDE_THE_SCENE) !== null;
}

/** Leave the field and come back to it, so that it applies its value or refuses it. */
function commitField(field: HTMLElement): void {
  const isText = field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement;
  const [start, end] = isText ? [field.selectionStart, field.selectionEnd] : [null, null];
  field.blur();
  if (!field.isConnected) return;
  field.focus({ preventScroll: true });
  // Some fields select everything on focus; the next key would then replace the value.
  if (isText && start !== null) field.setSelectionRange(start, end);
}

/**
 * Commit the focused field and every draft.
 *
 * @param whileHidden The engine stands still while the tab is hidden: wait for the tab, or stop.
 * @returns A promise that settles when the engine has the values, or null when there was
 *   nothing to commit. The engine applies a change and answers an export, or starts Play,
 *   in no fixed order within a frame, so a caller must wait before it asks for either.
 */
export function applyPendingEdits(
  dispatch: ((command: string, payload: unknown) => unknown) | null,
  whileHidden: 'wait' | 'stop' = 'wait',
): Promise<void> | null {
  if (typeof window === 'undefined') return null;
  const draftApplied = !window.dispatchEvent(new CustomEvent(COMMIT_EDITS_EVENT, { cancelable: true }));

  const field = document.activeElement;
  const isField = field instanceof HTMLElement && field.matches(FIELD_SELECTOR) && !isOutsideTheScene(field);
  if (isField) commitField(field);

  if ((!isField && !draftApplied) || !dispatch) return null;
  return engineCaughtUp(dispatch, whileHidden).then((caughtUp) => {
    if (caughtUp) return;
    console.warn('[Editor] The engine did not confirm the last edit before the scene was used.');
    showInfo('The engine did not answer in time. Check that your last change is there, and save again if it is not.');
  });
}
