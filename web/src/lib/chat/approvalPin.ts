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
import { getScriptById } from '@/stores/scriptLibraryStore';

export interface ApprovalPin {
  /** The library script an `attach_script_to_entity` call would run, or `null` for an unknown id. */
  libraryScript?: { name: string; source: string } | null;
  /** The code made from the graph of a `set_visual_script` call, or `null` when it does not compile. */
  visualScript?: string | null;
  /** The entity a call without an `entityId` acts on, or `null` when none was selected. */
  entityId?: string | null;
  /** The project a `publish_game` call would save and publish, and its start scene if it has several. `null` when none was open. */
  game?: {
    projectId: string;
    projectName: string | null;
    startScene: { id: string; name: string } | null;
    /** The ids of the conversations that the question listed as readable by others. The card finds them while it asks. */
    conversations?: string[];
  } | null;
}

/** What the editor has open when the question is made. */
export interface OpenProject {
  projectId: string | null;
  projectName: string | null;
  scenes: ReadonlyArray<{ id: string; name: string; isStartScene: boolean }>;
}

const startSceneOf = ({ scenes }: OpenProject) => (scenes.length > 1 ? scenes.find(({ isStartScene }) => isStartScene) : undefined);

export function pinForApproval(name: string, input: Record<string, unknown>, selectedId: string | null | undefined, open?: OpenProject): ApprovalPin | undefined {
  if (name === 'publish_game') {
    if (!open || open.projectId === null) return { game: null };
    const start = startSceneOf(open);
    return { game: { projectId: open.projectId, projectName: open.projectName, startScene: start ? { id: start.id, name: start.name } : null } };
  }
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
    const result = compileGraph(graph as Parameters<typeof compileGraph>[0]);
    return result.success ? result.code : null;
  } catch {
    // The handler fails on the same graph, so nothing runs.
    return null;
  }
}

/** The pin with what the question found out while it was asked. */
export const withConversations = (pin: ApprovalPin | undefined, conversations: string[] | undefined): ApprovalPin | undefined =>
  (pin?.game && conversations ? { ...pin, game: { ...pin.game, conversations } } : pin);

/** The arguments to run an approved call with, or why it must not run. */
export function applyPin(
  name: string,
  input: Record<string, unknown>,
  pin: ApprovalPin | undefined,
  open?: OpenProject,
): { input: Record<string, unknown> } | { error: string } {
  if (name === 'publish_game') {
    if (!pin?.game) return { error: 'Nothing was published. No project was open when you were asked.' };
    const { projectId, startScene, conversations } = pin.game;
    if (open?.projectId !== projectId) return { error: 'Nothing was published. Another project is open now than when you were asked.' };
    if ((startSceneOf(open)?.id ?? null) !== (startScene?.id ?? null)) {
      return { error: 'Nothing was published. The game starts with another scene now than when you were asked. Ask for it again.' };
    }
    // The handler goes on only with this project and this scene, whatever is opened while it works.
    const { projectId: _project, sceneId: _scene, conversations: _agreed, ...asked } = input;
    return { input: { ...asked, projectId, ...(conversations?.length ? { conversations } : {}), ...(startScene ? { sceneId: startScene.id } : {}) } };
  }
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
