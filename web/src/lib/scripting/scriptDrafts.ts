/**
 * Saves script drafts before the scene is saved, played or left, and lets go of a draft
 * whose script was changed elsewhere, such as by the assistant (#10643).
 */
import { entitiesGoneSincePlay } from '@/lib/scenes/deletedEntities';
import { useEditorStore } from '@/stores/editorStore';
import { dropScriptDrafts, useScriptDraftStore } from '@/stores/scriptDraftStore';
import { showInfo, showSuccess } from '@/lib/toast';
import { COMMIT_EDITS_EVENT } from '@/lib/workspace/pendingEdits';

type EditorState = ReturnType<typeof useEditorStore.getState>;

/** Ids come from scene files, so an inherited key must not read as a script. */
export function ownEntry<T>(entries: Record<string, T>, id: string): T | undefined {
  return Object.hasOwn(entries, id) ? entries[id] : undefined;
}

/**
 * Whether some script code would be lost with the scene. Not the draft of a deleted object: no
 * save can take it, so asking about it would never end. An object that the game deleted comes
 * back at Stop.
 */
export function hasDraftsToLose(): boolean {
  const { sceneGraph, engineMode } = useEditorStore.getState();
  const comingBack = engineMode === 'edit' ? [] : entitiesGoneSincePlay(sceneGraph);
  return [...useScriptDraftStore.getState().drafts.keys()].some((id) => Object.hasOwn(sceneGraph.nodes, id) || comingBack.includes(id));
}

function commitDrafts(event: Event): void {
  const state = useEditorStore.getState();
  const stored = (id: string) => ownEntry(state.allScripts, id) ?? (id === state.primaryId ? state.primaryScript : null);
  // The draft of a deleted object stays: undoing the delete brings the object back.
  const ready = [...useScriptDraftStore.getState().drafts]
    .filter(([id, { base }]) => ownEntry(state.sceneGraph.nodes, id) && stored(id)?.source === base);
  if (ready.length === 0) return;
  // Stop puts the scripts from before Play back, so a draft would be lost (#10584).
  if (state.engineMode !== 'edit') {
    showInfo('Your script changes are not saved yet. Press Stop, then save again.');
    return;
  }
  event.preventDefault();
  dropScriptDrafts(ready.map(([id]) => id));
  for (const [id, { source }] of ready) state.setScript(id, source, stored(id)?.enabled ?? true);
  if (ready.length > 1) showSuccess(`${ready.length} scripts saved.`);
}

function dropReplacedDrafts(state: EditorState, previous: EditorState): void {
  if (state.allScripts === previous.allScripts) return;
  for (const [id, { source, base }] of useScriptDraftStore.getState().drafts) {
    const now = ownEntry(state.allScripts, id);
    if (now === ownEntry(previous.allScripts, id) || now?.source === base) continue;
    const node = ownEntry(state.sceneGraph.nodes, id);
    if (!node) continue;
    dropScriptDrafts([id]);
    if (now?.source !== source) {
      showInfo(`The script of "${node.name}" was changed or removed elsewhere, so the code that you had not saved is gone.`);
    }
  }
}

// Listens only while there is something to save.
let stopWatching: (() => void) | null = null;
useScriptDraftStore.subscribe(({ drafts }) => {
  if (drafts.size === 0) {
    stopWatching?.();
    stopWatching = null;
  } else if (!stopWatching) {
    window.addEventListener(COMMIT_EDITS_EVENT, commitDrafts);
    const unsubscribe = useEditorStore.subscribe(dropReplacedDrafts);
    stopWatching = () => {
      window.removeEventListener(COMMIT_EDITS_EVENT, commitDrafts);
      unsubscribe();
    };
  }
});
