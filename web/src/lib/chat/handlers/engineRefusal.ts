import type { CommandResponse } from '@/hooks/useEngine';

/**
 * The engine's answer to a command, as a tool error when it is not an explicit acceptance. The
 * context's dispatcher is typed `=> void`, because most handlers ignore the answer. A tool that
 * says "applied" for a command that the engine refused is a claim the model then builds on.
 * @param command The command that was dispatched.
 * @param response What the dispatcher answered, if anything.
 * @returns The error text to return, or null when the engine accepted.
 */
export function engineRefusal(command: string, response: unknown): string | null {
  const answer = response as CommandResponse | undefined;
  if (answer?.success === true) return null;
  return `${command} was not applied: ${answer?.error ?? 'no engine confirmed the command'}`;
}
