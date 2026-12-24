import { create } from 'zustand';

/** Set while the code editor owes someone the focus: they asked for a script, and it is still opening. */
export const useScriptFocus = create<{ opener: Element | null; wanted: boolean }>(() => ({
  opener: null,
  wanted: false,
}));

/** Ask the code editor to take the focus as soon as it can (#10689). */
export function requestScriptFocus(): void {
  useScriptFocus.setState({ opener: document.activeElement, wanted: true });
}

/**
 * Answer the request, once.
 * @returns Whether the editor should take the focus. Not when the person began to type elsewhere
 * while the editor was loading.
 */
export function takeScriptFocus(): boolean {
  const { opener, wanted } = useScriptFocus.getState();
  if (!wanted) return false;
  useScriptFocus.setState({ opener: null, wanted: false });
  const active = document.activeElement;
  if (active === null || active === opener) return true;
  return !active.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
}
