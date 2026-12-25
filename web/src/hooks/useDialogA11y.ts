import { useEffect, useInsertionEffect, useRef, type RefObject } from 'react';
import { openDialogLayer, type DialogLayer } from '@spawnforge/ui';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

/** What Tab can reach in the dialog, in order. */
function tabStops(dialog: HTMLElement): HTMLElement[] {
  return [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((element) =>
    !element.closest('[hidden], [inert], [aria-hidden="true"]')
    // Not in jsdom, which has no layout.
    && (typeof element.checkVisibility !== 'function' || element.checkVisibility()));
}

const isNamedRadio = (element: Element | null): element is HTMLInputElement =>
  element instanceof HTMLInputElement && element.type === 'radio' && element.name !== '';

/** The controls that Tab treats as one stop: all buttons of a radio group, or the control itself. */
function sameStop(stops: HTMLElement[], stop: HTMLElement): HTMLElement[] {
  if (!isNamedRadio(stop)) return [stop];
  return stops.filter((other) => isNamedRadio(other) && other.name === stop.name && other.form === stop.form);
}

/** Wrap Tab at the ends of the dialog, and bring it back when the focus is outside. */
function keepTabInside(event: KeyboardEvent, dialog: HTMLElement): void {
  const stops = tabStops(dialog);
  if (stops.length === 0) {
    event.preventDefault();
    return;
  }
  const first = sameStop(stops, stops[0]);
  const last = sameStop(stops, stops[stops.length - 1]);
  const active = document.activeElement;
  const outside = active === dialog || !dialog.contains(active);
  const [end, start] = event.shiftKey ? [first, last] : [last, first];
  if (outside || end.some((control) => control === active)) {
    event.preventDefault();
    const target = start.find((control) => isNamedRadio(control) && control.checked);
    (target ?? (event.shiftKey ? stops[stops.length - 1] : stops[0])).focus();
  }
}

/**
 * Shared hook for modal dialog accessibility (WCAG 2.1 SC 2.1.2).
 *
 * Provides:
 * 1. Focus trap — Tab/Shift-Tab cycles within the dialog
 * 2. Escape key — calls onClose, if no other dialog is on top of this one. Leave
 *    onClose out for a dialog that Escape must not close.
 * 3. Auto-focus — moves focus into the dialog when it opens, unless a field with
 *    `autoFocus` has it. `initialFocus: 'dialog'` focuses the dialog itself, which
 *    then needs `tabIndex={-1}`.
 * 4. Focus return — to the element that had it before, when the dialog closes
 *
 * Usage, before the caller's `if (!isOpen) return null`:
 *   const dialogRef = useDialogA11y(onClose);
 *   <div ref={dialogRef} role="dialog" aria-modal="true" ...>
 */
export function useDialogA11y(
  onClose?: () => void,
  { initialFocus = 'first' }: { initialFocus?: 'first' | 'dialog' } = {},
): RefObject<HTMLDivElement | null> {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const layerRef = useRef<DialogLayer | null>(null);
  const openerRef = useRef<Element | null>(null);

  // An insertion effect runs before React applies `autoFocus`, so this still sees the
  // element that opened the dialog. The ref is empty until the dialog is in the page.
  useInsertionEffect(() => {
    if (!dialogRef.current && !layerRef.current) openerRef.current = document.activeElement;
  });

  // After every render, because the caller decides in its own render whether the dialog is there.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !layerRef.current) {
      layerRef.current = openDialogLayer();
      if (!dialog.contains(document.activeElement)) {
        (initialFocus === 'dialog' ? dialog : tabStops(dialog)[0] ?? dialog).focus();
      }
    } else if (!dialog && layerRef.current) {
      closeLayer(layerRef, openerRef);
    }
  });
  useEffect(() => () => closeLayer(layerRef, openerRef), []);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (!layerRef.current?.takesKey(e)) return;
      if (e.key === 'Escape' && onClose) {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) keepTabInside(e, dialogRef.current);
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  return dialogRef;
}

function closeLayer(layerRef: RefObject<DialogLayer | null>, openerRef: RefObject<Element | null>): void {
  if (!layerRef.current) return;
  layerRef.current.close();
  layerRef.current = null;
  const opener = openerRef.current;
  // Only when the focus went with the dialog: whoever closed it may have moved it already.
  const focusIsLost = !document.activeElement || document.activeElement === document.body;
  if (focusIsLost && opener instanceof HTMLElement && opener.isConnected) opener.focus();
}
