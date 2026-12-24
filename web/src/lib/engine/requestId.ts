/**
 * Mirrors `MAX_REQUEST_ID_LEN` in `engine/src/core/commands/scene.rs`, in bytes. The
 * engine refuses a command with a longer id.
 */
export const MAX_REQUEST_ID_LENGTH = 64;

/**
 * An id that a command carries and the event that answers it brings back.
 *
 * `crypto.randomUUID` throws outside a secure context. The command must go out anyway,
 * so the fallback is a string that is unique enough.
 */
export function newRequestId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}
