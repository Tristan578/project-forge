/**
 * Applies what the author is still typing before a keyboard shortcut uses the scene.
 *
 * Most fields apply their value when they lose the focus. A shortcut leaves the focus
 * where it is, so Ctrl+S saved, and Ctrl+P played, the scene without the last value
 * (#10643). Buttons never had the problem, because a click moves the focus.
 */
import { getCommandDispatcher } from '@/stores/editorStore';
import { engineCaughtUp } from '@/lib/engine/engineAnswers';

/**
 * Sent before a shortcut saves or plays. An editor with a draft of its own, or with a
 * change that it sends later, sends it now and calls `preventDefault()`.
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
 * Commit the focused field and every draft, then run `action`.
 *
 * With nothing to commit the action runs at once. Otherwise it waits until the engine has
 * the values: it applies a change and answers an export, or starts Play, in no fixed order
 * within a frame.
 */
export function commitPendingEdits(action: () => void): void {
  const draftApplied = !window.dispatchEvent(new CustomEvent(COMMIT_EDITS_EVENT, { cancelable: true }));

  const field = document.activeElement;
  const isField = field instanceof HTMLElement && field.matches(FIELD_SELECTOR) && !isOutsideTheScene(field);
  if (isField) commitField(field);

  const dispatch = getCommandDispatcher();
  if ((!isField && !draftApplied) || !dispatch) {
    action();
    return;
  }
  void engineCaughtUp(dispatch).then(action);
}
