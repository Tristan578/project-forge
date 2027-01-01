'use client';

import { useEffect } from 'react';
import {
  closeProjectAssets, hasUnfinishedUploads, openProjectAssets, projectSceneLoaded,
} from '@/lib/assets/projectAssets';
import { SCENE_LOADED_EVENT } from '@/lib/scenes/checkpointRecovery';
import { useEditorStore } from '@/stores/editorStore';

/** Puts the files of the open project back, and warns before the tab closes on an upload (#10565). */
export function useProjectAssetSync(): void {
  const projectId = useEditorStore((s) => s.projectId);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (hasUnfinishedUploads()) event.preventDefault();
    };
    window.addEventListener(SCENE_LOADED_EVENT, projectSceneLoaded);
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener(SCENE_LOADED_EVENT, projectSceneLoaded);
      window.removeEventListener('beforeunload', warn);
      closeProjectAssets();
    };
  }, []);

  useEffect(() => openProjectAssets(projectId), [projectId]);
}
