import type { ExecutorContext, OrchestratorStepError, ExecutorResult } from '../types';

export function makeStepError(
  code: string,
  message: string,
  userFacingMessage: string,
  retryable = false,
  details?: unknown,
): OrchestratorStepError {
  return { code, message, userFacingMessage, retryable, details };
}

export function failResult(error: OrchestratorStepError): ExecutorResult {
  return { success: false, error };
}

export function successResult(output: Record<string, unknown> = {}): ExecutorResult {
  return { success: true, output };
}

/** How long the engine may take to leave Play. It needs a frame or two. */
const STOP_DEADLINE_MS = 5_000;

/**
 * Stop a game that runs, because what is made during Play is gone after Stop.
 * @returns `null` once the engine is back in the editor, or why nothing may be made now.
 */
export async function endRunningGame(ctx: ExecutorContext): Promise<ExecutorResult | null> {
  const runs = () => ['play', 'paused'].includes(ctx.getStore().engineMode);
  if (!runs()) return null;
  ctx.getStore().stop();
  const deadline = Date.now() + STOP_DEADLINE_MS;
  while (runs()) {
    if (ctx.signal.aborted) return failResult(makeStepError('ABORTED', 'Executor was aborted while the running game was stopped', 'The build was stopped.'));
    if (Date.now() > deadline) return failResult(makeStepError('GAME_STILL_RUNS', 'The engine did not leave Play', 'The running game could not be stopped. Press Stop, then build again.'));
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  }
  return null;
}
