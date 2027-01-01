import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';

/** Open dialogs, the last one on top. They all listen on the document, so each hears every key. */
const layers: object[] = [];
/** Custom dialogs with their own keyboard and focus behavior, tracked for visibility only. */
const visibleDialogs = new Set<object>();
/** Who wants to know when a dialog opens or closes. */
const listeners = new Set<() => void>();
const tellListeners = () => { for (const listener of listeners) listener(); };
/** Which dialog took a key. A dialog that closes on it leaves the one below on top for the same event. */
const takenBy = new WeakMap<Event, object>();

export interface DialogLayer {
  /** Whether this dialog may react to the key: it is on top, and no other took it. */
  takesKey: (event: Event) => boolean;
  close: () => void;
}

/** Put a dialog on top of the open ones. For hooks; a component uses `useDialogLayer`. */
export function openDialogLayer(): DialogLayer {
  const layer = {};
  layers.push(layer);
  tellListeners();
  return {
    takesKey: (event) => {
      const taker = takenBy.get(event);
      if (layers[layers.length - 1] !== layer || (taker !== undefined && taker !== layer)) return false;
      takenBy.set(event, layer);
      return true;
    },
    close: () => {
      const index = layers.indexOf(layer);
      if (index < 0) return;
      layers.splice(index, 1);
      tellListeners();
    },
  };
}

/**
 * For a dialog with a key listener of its own on the document or window: begin the listener
 * with `if (!takesKey(event)) return;`, so that a key meant for a dialog on top of it, such
 * as Escape in a question it asked, does not close it too. `useDialogA11y` does this already.
 */
export function useDialogLayer(isOpen: boolean): (event: Event) => boolean {
  const layerRef = useRef<DialogLayer | null>(null);
  useEffect(() => {
    if (!isOpen) return;
    const layer = openDialogLayer();
    layerRef.current = layer;
    return () => {
      layer.close();
      layerRef.current = null;
    };
  }, [isOpen]);
  return useCallback((event: Event) => layerRef.current?.takesKey(event) ?? false, []);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Track a custom dialog's presence without changing its keyboard ownership. */
export function useDialogPresence(isOpen: boolean): void {
  useLayoutEffect(() => {
    if (!isOpen) return;
    const marker = {};
    visibleDialogs.add(marker);
    tellListeners();
    return () => {
      visibleDialogs.delete(marker);
      tellListeners();
    };
  }, [isOpen]);
}

/** Current visibility for timers and other event callbacks outside render. */
export function isAnyDialogOpen(): boolean {
  return layers.length > 0 || visibleDialogs.size > 0;
}

/** Whether any dialog is open. For what must not be shown behind one. */
export function useIsDialogOpen(): boolean {
  return useSyncExternalStore(subscribe, isAnyDialogOpen, () => false);
}
