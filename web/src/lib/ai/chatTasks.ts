/**
 * Requests to /api/chat for which the server has the instructions.
 *
 * Only some plans may send instructions of their own (`systemOverride`). A task is one of a
 * fixed list, so it works on every plan, and nobody can use it for anything else. It must stay
 * free of browser code: the route imports it.
 */
import { MODIFIER_SYSTEM_PROMPT } from './modifierCommands';

export const CHAT_TASK_INSTRUCTIONS = {
  /** `gameModifier.ts`: answers with a plan as JSON, and calls no tools. */
  plan_changes: MODIFIER_SYSTEM_PROMPT,
} as const;

export type ChatTask = keyof typeof CHAT_TASK_INSTRUCTIONS;

export const isChatTask = (value: unknown): value is ChatTask =>
  typeof value === 'string' && Object.hasOwn(CHAT_TASK_INSTRUCTIONS, value);
