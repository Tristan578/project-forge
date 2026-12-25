'use client';

import { reloadOnPurpose } from '@/lib/navigation/leaveOnPurpose';
import { keepSetForLater } from '@/lib/scenes/projectSet';
import { keepScenesHere } from '@/lib/scenes/scenesOnlyHere';
import { showError } from '@/lib/toast';
import { useEditorStore } from '@/stores/editorStore';
import { useSaveConflictStore } from '@/stores/saveConflictStore';
import { SaveConflictDialog } from './SaveConflictDialog';

/** Asks which version to keep when a save finds a newer one, whoever has started the save. Once in each layout. */
export function SaveConflictHost() {
  const projectId = useEditorStore((s) => s.projectId);
  const conflict = useSaveConflictStore((s) => s.conflict);
  const openNewer = () => {
    if (!conflict) return;
    try {
      keepScenesHere(conflict.projectId, [conflict.mine]);
      keepSetForLater(conflict.projectId);
    } catch (error) {
      console.error('[Scenes] The scene, or the menus and conversations, could not be kept in this browser:', error);
      showError(`This browser has no room to keep your version of the scene "${conflict.mine.name.slice(0, 40)}", or your menus and conversations. `
        + 'Nothing was changed. Cancel and download the scene as a file, or free up browser storage, and try again.');
      return;
    }
    reloadOnPurpose();
  };
  return (
    <SaveConflictDialog
      // Another project can be open by now.
      open={conflict !== null && conflict.projectId === projectId}
      savedAt={conflict?.newest.updatedAt ?? null}
      onOpenNewer={openNewer}
      onReplace={() => conflict?.answer('replace')}
      onClose={() => conflict?.answer('cancel')}
    />
  );
}
