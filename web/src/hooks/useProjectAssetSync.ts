'use client';

import { useEffect } from 'react';
import {
  closeProjectAssets, hasUnfinishedUploads, openProjectAssets, projectSceneLoaded,
} from '@/lib/assets/projectAssets';
import { SCENE_LOADED_EVENT } from '@/lib/scenes/checkpointRecovery';
import { useEditorStore } from '@/stores/editorStore';

/** Stays when the editor is left: a file that is not stored yet is only in this tab. */
function warnBeforeClosing(event: BeforeUnloadEvent): void {
  if (hasUnfinishedUploads()) event.preventDefault();
}

/** Puts the files of the open project back, and warns before the tab closes on an upload (#10565). */
export function useProjectAssetSync(): void {
  const projectId = useEditorStore((s) => s.projectId);

  useEffect(() => {
    window.addEventListener(SCENE_LOADED_EVENT, projectSceneLoaded);
    window.addEventListener('beforeunload', warnBeforeClosing);
    return () => {
      window.removeEventListener(SCENE_LOADED_EVENT, projectSceneLoaded);
      closeProjectAssets();
    };
  }, []);

  useEffect(() => openProjectAssets(projectId), [projectId]);
}
