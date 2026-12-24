import { getCommandDispatcher } from '@/stores/editorStore';
import { applyPendingEdits } from './pendingEdits';

/** Commit the focused field and every draft, then run `action`: at once when there was nothing to commit. */
export function commitPendingEdits(action: () => void): void {
  const applied = applyPendingEdits(getCommandDispatcher());
  if (applied) void applied.then(action);
  else action();
}
