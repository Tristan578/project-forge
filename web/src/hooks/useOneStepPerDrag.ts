import { useEffect, type RefObject } from 'react';
import { useEditorStore } from '@/stores/editorStore';

/**
 * Makes one step of Undo of one drag of a slider or in a colour picker inside `panel` (#10844).
 *
 * Listens to the events of the browser, because React has one name for two of them: `input` is
 * sent all the time during a drag, and `change` when it ends. An arrow key that is held down
 * sends both each time, so there the key ends it.
 */
export function useOneStepPerDrag(panel: RefObject<HTMLElement | null>): void {
  const holdSceneSettings = useEditorStore((s) => s.holdSceneSettings);

  useEffect(() => {
    const element = panel.current;
    if (!element) return;
    let isHeld = false;
    let isKeyDown = false;
    const hold = (held: boolean) => {
      if (held === isHeld) return;
      isHeld = held;
      holdSceneSettings(held);
    };
    const listeners = new AbortController();
    const { signal } = listeners;
    element.addEventListener('input', ({ target }) => {
      if (target instanceof HTMLInputElement && (target.type === 'range' || target.type === 'color')) hold(true);
    }, { signal });
    element.addEventListener('change', () => { if (!isKeyDown) hold(false); }, { signal });
    element.addEventListener('keydown', () => { isKeyDown = true; }, { signal });
    // A slider that ends where it began sends no `change`.
    for (const end of ['keyup', 'pointerup', 'pointercancel', 'blur']) {
      window.addEventListener(end, () => { isKeyDown = false; hold(false); }, { signal });
    }
    return () => { listeners.abort(); hold(false); };
  }, [panel, holdSceneSettings]);
}
