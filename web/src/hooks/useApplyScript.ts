'use client';

import { useCallback } from 'react';
import { ownEntry } from '@/lib/scripting/scriptDrafts';
import { useEditorStore } from '@/stores/editorStore';
import { useConfirmDialog } from './useConfirmDialog';

/**
 * Puts a script from a panel on the selected object. An object has one script, so this
 * asks first when it already has another one: the panel does not show it.
 */
export function useApplyScript() {
  const { confirm, ConfirmDialogPortal } = useConfirmDialog();

  const applyScript = useCallback(async (entityId: string, source: string, template?: string) => {
    const { allScripts, sceneGraph, setScript } = useEditorStore.getState();
    const current = ownEntry(allScripts, entityId);
    const name = sceneGraph.nodes[entityId]?.name ?? entityId;
    if (current && current.source !== source && !(await confirm(
      `"${name}" already has a script, and an object can have only one. Undo brings the old one back.`,
      'Replace the script?',
    ))) return;
    setScript(entityId, source, true, template);
  }, [confirm]);

  return { applyScript, ConfirmDialogPortal };
}
