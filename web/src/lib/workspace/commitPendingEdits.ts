import { getCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { applyPendingEdits } from './pendingEdits';

/** Commit the focused field and every draft, then run `action`: at once when there was nothing to commit. */
export function commitPendingEdits(action: () => void): void {
  const applied = applyPendingEdits(getCommandDispatcher());
  if (applied) void applied.then(action);
  else action();
}

/** Start Play with what the author is still typing, for the button and the shortcut. */
export function playWithPendingEdits(): void {
  commitPendingEdits(() => {
    // It may start a moment later, and a second press must not start it again.
    const { engineMode, play } = useEditorStore.getState();
    if (engineMode !== 'edit' || !play()) return;
    // The script editor is a tab in front of the scene, and the game would run unseen behind it.
    useWorkspaceStore.getState().api?.getPanel('scene-viewport')?.api.setActive();
  });
}
