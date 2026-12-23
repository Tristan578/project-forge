/**
 * Applies what the author is still typing before a keyboard shortcut uses the scene.
 *
 * Most fields apply their value when they lose the focus. A shortcut leaves the focus
 * where it is, so Ctrl+S saved, and Ctrl+P played, the scene without the last value
 * (#10643). Buttons never had the problem, because a click moves the focus.
 */

/** Sent before a shortcut saves or plays. An editor with its own draft applies it now. */
export const COMMIT_EDITS_EVENT = 'forge:commit-edits';

const FIELD_SELECTOR = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

/**
 * Commit the focused field and every draft, then run `action`.
 *
 * With nothing in a field the action runs at once. Otherwise it waits for two frames:
 * the engine applies a changed value and answers an export in the same frame, in no
 * fixed order, so the value has to be in the world one frame earlier.
 */
export function commitPendingEdits(action: () => void): void {
  const draftApplied = !window.dispatchEvent(new CustomEvent(COMMIT_EDITS_EVENT, { cancelable: true }));

  const field = document.activeElement;
  const isField = field instanceof HTMLElement && field.matches(FIELD_SELECTOR);
  if (isField) {
    // The field reacts as it does when the author leaves it, also to an invalid value.
    const isText = field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement;
    const [start, end] = isText ? [field.selectionStart, field.selectionEnd] : [null, null];
    field.blur();
    if (field.isConnected) {
      field.focus({ preventScroll: true });
      // Some fields select everything on focus; the next key would then replace the value.
      if (isText && start !== null) field.setSelectionRange(start, end);
    }
  }

  if (!isField && !draftApplied) {
    action();
    return;
  }
  requestAnimationFrame(() => requestAnimationFrame(action));
}
