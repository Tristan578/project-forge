'use client';

import { useEffect } from 'react';
import { reloadOnPurpose } from '@/lib/navigation/leaveOnPurpose';
import { keepSetForLater } from '@/lib/scenes/projectSet';
import { keepScenesHere } from '@/lib/scenes/scenesOnlyHere';
import { showError } from '@/lib/toast';
import { useEditorStore } from '@/stores/editorStore';
import { useSaveConflictStore } from '@/stores/saveConflictStore';
import { OverEverything } from './OverEverything';
import { SaveConflictDialog } from './SaveConflictDialog';

/** Asks which version to keep when a save finds a newer one, whoever has started the save. Once in each layout. */
export function SaveConflictHost() {
  const projectId = useEditorStore((s) => s.projectId);
  const conflict = useSaveConflictStore((s) => s.conflict);
  useEffect(() => {
    const { setHosted } = useSaveConflictStore.getState();
    setHosted(true);
    return () => setHosted(false);
  }, []);
  // Another project can be open by now. Then there is nothing to choose any more.
  const isOutdated = conflict !== null && conflict.projectId !== projectId;
  useEffect(() => { if (isOutdated) conflict?.answer('cancel'); }, [isOutdated, conflict]);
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
  if (!conflict || isOutdated) return null;
  return (
    // "Save first" can lead here from the template gallery.
    <OverEverything>
      <SaveConflictDialog
        open
        savedAt={conflict.newest.updatedAt}
        onOpenNewer={openNewer}
        onReplace={() => conflict.answer('replace')}
        onClose={() => conflict.answer('cancel')}
      />
    </OverEverything>
  );
}
