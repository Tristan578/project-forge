import { toast } from 'sonner';

/** @param options With an `id`, a later message takes the place of an earlier one that has it. */
export function showError(message: string, options?: { id: string }): void {
  if (options) toast.error(message, options);
  else toast.error(message);
}

/**
 * An error the reader has to ACT on, not merely notice.
 *
 * `showError` inherits sonner's default visible duration (4 s; sonner exports no
 * constant for it, so that number is prose here rather than a mirror). That is
 * long enough to register that something went wrong and far too short to read a
 * two-step remediation, find the named entity in the Hierarchy and tick a
 * checkbox. For a diagnostic the engine emits only on an Edit->Play transition
 * it is worse than terse: once it dismisses, the only way back to the message is
 * to stop and press Play again, so the guidance is not merely hurried but
 * unrecoverable.
 *
 * Stays up until dismissed, and carries the close control that makes dismissing
 * it possible — an indefinite toast with no way to close it is an obstruction,
 * not a warning.
 *
 * `id` DEDUPES. sonner keys toasts by id, so an id turns N concurrent failures
 * that produce the same message into one toast rather than a stack of
 * identical ones. Optional, because most callers raise a one-off.
 */
export function showPersistentError(message: string, options?: { id?: string }): void {
  // sonner's ExternalToast.id doesn't accept an explicit `undefined` under
  // exactOptionalPropertyTypes; conditional spread omits the key when the
  // caller passed none.
  toast.error(message, {
    duration: Infinity,
    closeButton: true,
    ...(options?.id !== undefined ? { id: options.id } : {}),
  });
}

/** A warning that stays until it is dismissed or its action, if it has one, is used. */
export function showPersistentWarning(
  message: string,
  options: { id: string; action?: { label: string; onClick: () => void } },
): void {
  toast.warning(message, { duration: Infinity, closeButton: true, ...options });
}

/**
 * Says what the editor does now. Stays until {@link dismissToast} closes it. It is there at
 * once, without sonner's fade, because the work can block the tab right after it.
 */
export function showWorking(message: string, options: { id: string }): void {
  toast.loading(message, { ...options, style: { opacity: 1, transition: 'none' } });
}

/** Something is being loaded. Stays until {@link dismissToast} is called with the same `id`. */
export function showLoading(message: string, options: { id: string }): void {
  toast.loading(message, options);
}

/** Close the toast raised with `id`, if it is still up. A no-op otherwise. */
export function dismissToast(id: string): void {
  toast.dismiss(id);
}

export function showSuccess(message: string): void {
  toast.success(message);
}

export function showInfo(message: string): void {
  toast(message);
}

/** News that takes longer to read than a normal message stays up. It has a close button. */
export function showPersistentInfo(message: string, options?: { id?: string }): void {
  toast(message, {
    duration: Infinity,
    closeButton: true,
    ...(options?.id !== undefined ? { id: options.id } : {}),
  });
}
