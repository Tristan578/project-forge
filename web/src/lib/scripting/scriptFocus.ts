import { create } from 'zustand';

/** Whose script was asked for, while the code editor still owes that person the focus. */
export const useScriptFocus = create<{ entityId: string | null; opener: Element | null }>(() => ({
  entityId: null,
  opener: null,
}));

/** Ask the code editor of this object to take the focus as soon as it can (#10689). */
export function requestScriptFocus(entityId: string): void {
  useScriptFocus.setState({ entityId, opener: document.activeElement });
}

/** Take the request back, when the person turned to something else. */
export function dropScriptFocus(): void {
  useScriptFocus.setState({ entityId: null, opener: null });
}

/**
 * Answer the request, once.
 * @param entityId Whose code the editor shows. A request for another object stays: its editor is still to come.
 * @returns Whether the editor should take the focus. Not when the person began to type elsewhere
 * while the editor was loading.
 */
export function takeScriptFocus(entityId: string): boolean {
  const request = useScriptFocus.getState();
  if (request.entityId !== entityId) return false;
  dropScriptFocus();
  const active = document.activeElement;
  if (active === null || active === request.opener) return true;
  return !active.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
}
