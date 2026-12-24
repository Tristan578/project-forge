/**
 * For tools that read or change one object.
 *
 * None of them may take the store's `primary*` values for that object: those belong to
 * whatever is selected, and may be a frame old (#10647, #10661).
 * `everyTool.test.ts` runs every tool that names an object and looks for that.
 */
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
  if (!answer) return { error: fail('The engine did not answer. It pauses while the editor tab is hidden, and is not there until the editor has loaded.') };
  if (!answer.found) return { error: fail(`There is no object with id ${id}.`) };
  return { object: answer };
}

/**
 * Send a partial change, which the engine merges into the object's own component, and say
 * whether it could.
 * @param part What the object must have for the change to do anything.
 */
export async function changeObject(
  ctx: ToolCallContext,
  command: string,
  entityId: string,
  fields: object,
  part?: { key: 'material' | 'light'; name: string },
): Promise<ExecutionResult | null> {
  const response = ctx.dispatchCommand(command, { ...fields, entityId });
  if (response && !response.success) return fail(response.error ?? 'The engine refused the change.');
  const { object, error } = await askAbout(ctx, entityId);
  if (error) return error;
  if (part && object[part.key] === null) return fail(`${object.name ?? entityId} has no ${part.name}, so nothing changed.`);
  return null;
}
