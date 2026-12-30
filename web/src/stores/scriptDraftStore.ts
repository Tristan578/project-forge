/**
 * Script code that is typed and not saved yet, by the object it belongs to.
 *
 * Outside the script editor, so that closing its panel does not lose the code. Ids come
 * from scene files and repeat in a copy of a scene, so the drafts end with their scene
 * (`editorStore` drops them when the engine accepts another one). What is done with a
 * draft is in `lib/scripting/scriptDrafts`.
 */
import { create } from 'zustand';

export interface ScriptDraft {
  source: string;
  /** The stored script that the author started from. */
  base: string;
}

export const useScriptDraftStore = create<{ drafts: ReadonlyMap<string, ScriptDraft> }>(() => ({ drafts: new Map() }));

export function keepScriptDraft(entityId: string, draft: ScriptDraft): void {
  useScriptDraftStore.setState(({ drafts }) => ({ drafts: new Map(drafts).set(entityId, draft) }));
}

export function dropScriptDrafts(entityIds: readonly string[]): void {
  const { drafts } = useScriptDraftStore.getState();
  if (!entityIds.some((id) => drafts.has(id))) return;
  useScriptDraftStore.setState({ drafts: new Map([...drafts].filter(([id]) => !entityIds.includes(id))) });
}

export function hasScriptDrafts(): boolean {
  return useScriptDraftStore.getState().drafts.size > 0;
}
