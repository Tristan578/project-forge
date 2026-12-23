/**
 * What an approval question showed that is not in the call's arguments (#10581).
 *
 * Some calls name a thing that is looked up later: a library script by its id, or "the
 * selected entity". Between the question and the run, that thing can change, also through
 * another call that is approved in the same turn. So it is looked up once, when the
 * question is made, and kept with the call. The question shows this, and `applyPin`
 * makes sure that this is what runs.
 */
import { getScriptById } from '@/stores/scriptLibraryStore';

export interface ApprovalPin {
  /** The library script an `attach_script_to_entity` call would run, or `null` for an unknown id. */
  libraryScript?: { name: string; source: string } | null;
  /** The entity a call without an `entityId` acts on. */
  entityId?: string;
}

export function pinForApproval(name: string, input: Record<string, unknown>, selectedId: string | null | undefined): ApprovalPin | undefined {
  if (name === 'attach_script_to_entity') {
    const script = typeof input.scriptId === 'string' ? getScriptById(input.scriptId) : undefined;
    return { libraryScript: script ? { name: script.name, source: script.source } : null };
  }
  if (name === 'create_script' && input.entityId === undefined && selectedId) return { entityId: selectedId };
  return undefined;
}

/** The arguments to run an approved call with, or why it must not run. */
export function applyPin(
  name: string,
  input: Record<string, unknown>,
  pin: ApprovalPin | undefined,
): { input: Record<string, unknown> } | { error: string } {
  if (name === 'attach_script_to_entity') {
    const script = typeof input.scriptId === 'string' ? getScriptById(input.scriptId) : undefined;
    if (!pin?.libraryScript) return { error: 'This script was not in the library when you were asked, so nothing was added.' };
    if (script?.source !== pin.libraryScript.source) {
      return { error: `The library script "${pin.libraryScript.name}" changed after you were asked, so it was not added. Ask for it again to see the new code.` };
    }
  }
  return { input: pin?.entityId === undefined ? input : { ...input, entityId: pin.entityId } };
}
