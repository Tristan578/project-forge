/**
 * What an approval question showed that is not in the call's arguments (#10581).
 *
 * Some calls name a thing that is looked up later: a library script by its id, or "the
 * selected entity". Between the question and the run, that thing can change, also through
 * another call that is approved in the same turn. So it is looked up once, when the
 * question is made, and kept with the call. The question shows this, and `applyPin`
 * makes sure that this is what runs.
 */
import { compileGraph } from '@/lib/scripting/graphCompiler';
import { zVisualScriptGraph } from '@/lib/scripting/visualScriptSource';
import { getScriptById } from '@/stores/scriptLibraryStore';

export interface ApprovalPin {
  /** The library script an `attach_script_to_entity` call would run, or `null` for an unknown id. */
  libraryScript?: { name: string; source: string } | null;
  /** The code made from the graph of a `set_visual_script` call, or `null` when it does not compile. */
  visualScript?: string | null;
  /** The entity a call without an `entityId` acts on, or `null` when none was selected. */
  entityId?: string | null;
}

export function pinForApproval(name: string, input: Record<string, unknown>, selectedId: string | null | undefined): ApprovalPin | undefined {
  if (name === 'attach_script_to_entity') {
    const script = typeof input.scriptId === 'string' ? getScriptById(input.scriptId) : undefined;
    return { libraryScript: script ? { name: script.name, source: script.source } : null };
  }
  if (name === 'create_script' && input.entityId === undefined) return { entityId: selectedId ?? null };
  // Once, not each time the question is drawn. The handler makes the same code from the same graph.
  if (name === 'set_visual_script') return { visualScript: compiled(input.graph) };
  return undefined;
}

function compiled(graph: unknown): string | null {
  try {
    const result = compileGraph(zVisualScriptGraph.parse(graph));
    return result.success ? result.code : null;
  } catch {
    // The handler fails on the same graph, so nothing runs.
    return null;
  }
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
  // How long a chain can be depends on the stack that is left, so a graph can fail to
  // compile for the question and compile for the handler.
  if (name === 'set_visual_script' && (typeof pin?.visualScript !== 'string' || compiled(input.graph) !== pin.visualScript)) {
    return { error: 'This visual script did not compile when you were asked, so its code could not be shown and nothing was added.' };
  }
  if (name === 'create_script' && input.entityId === undefined) {
    if (!pin?.entityId) return { error: 'No object was selected when you were asked, so nothing was added.' };
    return { input: { ...input, entityId: pin.entityId } };
  }
  return { input };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Tools that run, or keep, the `source` in their arguments. Others ignore one that is given. */
const USES_SOURCE: ReadonlySet<string> = new Set(['set_script', 'create_script', 'apply_script_template', 'update_library_script']);

/**
 * The code that an approved call would use, as it is written. Only what the tool's handler
 * reads: an argument that it ignores must not look like the code that runs.
 */
export function scriptsOf(name: string, input: Record<string, unknown>, pin: ApprovalPin | undefined): { title: string; source: string }[] {
  if (name === 'attach_script_to_entity') {
    const script = pin?.libraryScript;
    return script ? [{ title: `The script “${script.name}”`, source: script.source }] : [];
  }
  if (USES_SOURCE.has(name)) return typeof input.source === 'string' ? [{ title: 'The script', source: input.source }] : [];
  if (name === 'configure_game_mechanics' && Array.isArray(input.entityConfigs)) {
    return input.entityConfigs.flatMap((config: unknown) =>
      (isRecord(config) && isRecord(config.script) && typeof config.script.source === 'string'
        ? [{ title: `The script for “${String(config.entityName)}”`, source: config.script.source }]
        : []));
  }
  if (name === 'set_visual_script') {
    return typeof pin?.visualScript === 'string' ? [{ title: 'The code made from the visual script', source: pin.visualScript }] : [];
  }
  return [];
}
