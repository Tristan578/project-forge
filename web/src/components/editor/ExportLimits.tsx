'use client';

import { missingInExport } from '@/lib/export/missingInExport';
import { useDialogueStore } from '@/stores/dialogueStore';
import { useEditorStore } from '@/stores/editorStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';

/** What will be missing in the exported game, so that its creator does not hear it from a player. */
export function ExportLimits({ id }: { id: string }) {
  const scripts = useEditorStore((s) => s.allScripts);
  const audio = useEditorStore((s) => s.entityAudio);
  const sceneId = useEditorStore((s) => s.activeSceneId);
  const screens = useUIBuilderStore((s) => s.screens);
  const trees = useDialogueStore((s) => s.dialogueTrees);
  const missing = missingInExport({
    scripts: scripts ?? {}, sounds: Object.keys(audio ?? {}).length, conversations: Object.keys(trees).length, screens, sceneId: sceneId ?? null,
  });
  if (missing.length === 0) return null;
  return (
    <div id={id} role="note" className="rounded border border-amber-700/60 bg-amber-950/40 p-3 text-xs text-amber-100">
      <p className="font-medium">Not in the exported game:</p>
      <ul className="mt-1 list-disc space-y-1 pl-4">
        {missing.map((text) => <li key={text}>{text}</li>)}
      </ul>
    </div>
  );
}
