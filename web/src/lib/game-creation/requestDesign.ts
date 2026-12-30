/** Asking the assistant for a design (#10180). The brief panel, the chat and the quick start all ask here. */

/** The server's refusal, in words for the creator. */
export class DesignRequestError extends Error {
  constructor(message: string, readonly code?: unknown) {
    super(message);
    this.name = 'DesignRequestError';
  }
}

/** @throws {DesignRequestError} When the server refuses. An abort and a lost connection come through as they are. */
export async function requestDesign(prompt: string, projectType: '2d' | '3d', signal: AbortSignal): Promise<unknown> {
  const res = await fetch('/api/game/decompose', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt, projectType }),
    signal,
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: 'Unknown error' }));
    // `message` before `error`: /api/game/decompose sends a machine code in
    // `error` (e.g. 'decomposition_failed', 'validation_error') and the
    // human-readable text in `message` — picking `error` first showed users
    // the code itself. Falls back to `error` for the one response shape
    // that has no `message` (the ApiKeyError branch, where `error` IS the
    // human-readable text), then to the generic status-code string.
    throw new DesignRequestError(body.message ?? body.error ?? `Decomposition failed (${res.status})`, body.error);
  }

  return (await res.json() as { gdd: unknown }).gdd;
}
