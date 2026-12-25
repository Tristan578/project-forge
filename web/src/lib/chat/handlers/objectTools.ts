/**
 * For tools that read or change one object.
 *
 * None of them may take the store's `primary*` values for that object: those belong to
 * whatever is selected, and may be a frame old (#10647, #10661).
 * `everyTool.test.ts` runs every tool that names an object and looks for that.
 */
import { isTabHidden } from '@/lib/engine/engineAnswers';
import { readObject, type ObjectState } from '@/lib/engine/objectState';
import type { ExecutionResult, ToolCallContext } from './types';

const fail = (error: string): ExecutionResult => ({ success: false, error });

export type Asked = { object: ObjectState; error?: undefined } | { object?: undefined; error: ExecutionResult };

/**
 * Ask the engine for an object.
 * @param entityId Which one; without it, the selected one.
 */
export async function askAbout(ctx: ToolCallContext, entityId: string | undefined): Promise<Asked> {
  const id = entityId ?? ctx.store.primaryId;
  if (!id) return { error: fail('No object is selected. Give an entityId.') };
  const answer = await readObject(ctx.dispatchCommand, id);
  if (!answer) {
    return { error: fail(isTabHidden()
      ? 'The editor tab is hidden, and the engine only answers while it is visible. Ask the user to open the tab, then try again.'
      : 'The engine did not answer. Try again when the editor has loaded.') };
  }
  if (!answer.found) return { error: fail(`There is no object with id ${id}.`) };
  return { object: answer };
}

/** `entityId`, `entityIds`, `entityIdA`, `targetEntityId`, `targetEntity` and the like. */
export const NAMES_OBJECTS = /^(entityId[AB]?|entityIds|\w+EntityIds?|targetEntity)$/;

/**
 * The objects that a call names and the scene does not have.
 *
 * A change to one of them is dropped by the engine without a word, and the tool reported a
 * success. The scene list is a moment behind, so the engine is asked about an id that is not
 * in it. Without an answer, as in a hidden tab, nothing counts as missing.
 */
export async function missingObjects(ctx: ToolCallContext, input: Record<string, unknown>): Promise<string[]> {
  const nodes = ctx.store.sceneGraph?.nodes ?? {};
  const named = Object.entries(input)
    .filter(([key]) => NAMES_OBJECTS.test(key))
    .flatMap(([, value]) => value)
    .filter((id): id is string => typeof id === 'string' && id !== '' && !Object.hasOwn(nodes, id));
  const unknown = [...new Set(named)];
  const answers = await Promise.all(unknown.map((id) => readObject(ctx.dispatchCommand, id)));
  return unknown.filter((_, i) => answers[i]?.found === false);
}

export type Changed = { error: ExecutionResult } | { error?: undefined; note?: string };

/**
 * Send a partial change, which the engine merges into the object's own component, and say
 * whether it could.
 * @param part What the object must have for the change to do anything.
 * @returns A note when the engine accepted the change and has not made it yet. That is no
 *   failure: it makes the change with its next frame, and there is none in a hidden tab.
 */
export async function changeObject(
  ctx: ToolCallContext,
  command: string,
  entityId: string,
  fields: object,
  part?: 'material' | 'light',
): Promise<Changed> {
  const response = ctx.dispatchCommand(command, { ...fields, entityId });
  if (response && !response.success) return { error: fail(response.error ?? 'The engine refused the change.') };
  const object = await readObject(ctx.dispatchCommand, entityId);
  if (!object) {
    return { note: isTabHidden()
      ? 'The change was accepted. It shows once the editor tab is visible again. Do not send it again.'
      : 'The change was accepted, but the engine has not confirmed it yet.' };
  }
  if (!object.found) return { error: fail(`There is no object with id ${entityId}.`) };
  if (part && object[part] === null) return { error: fail(`${object.name ?? entityId} has no ${part}, so nothing changed.`) };
  return {};
}

/** The answer of a tool that changed an object. */
export function changeResult(change: Changed, result?: Record<string, unknown>): ExecutionResult {
  if (change.error) return change.error;
  if (!result && !change.note) return { success: true };
  return { success: true, result: { ...result, ...(change.note && { note: change.note }) } };
}
