'use client';

import { missingInExport } from '@/lib/export/missingInExport';
import { LINES_ARE_PUBLIC } from '@/lib/publishing/linesArePublic';
import { useDialogueStore } from '@/stores/dialogueStore';
import { useEditorStore } from '@/stores/editorStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';

/** What will be missing in the exported game, and what its players can read, so that its creator knows it first. */
export function ExportLimits({ id }: { id: string }) {
  const scripts = useEditorStore((s) => s.allScripts);
  const audio = useEditorStore((s) => s.entityAudio);
  const sceneId = useEditorStore((s) => s.activeSceneId);
  const screens = useUIBuilderStore((s) => s.screens);
  const components = useEditorStore((s) => s.allGameComponents);
  const hasTrees = useDialogueStore((s) => Object.keys(s.dialogueTrees).length > 0);
  const talks = hasTrees && (Object.values(scripts ?? {}).some(({ enabled, source }) => enabled && /dialogue/i.test(source))
    || Object.values(components ?? {}).flat().some(({ type }) => type === 'dialogueTrigger'));
  const missing = missingInExport({
    scripts: scripts ?? {}, sounds: Object.keys(audio ?? {}).length, screens, sceneId: sceneId ?? null,
  });
  if (missing.length === 0 && !talks) return null;
  return (
    <div id={id} role="note" className="rounded border border-amber-700/60 bg-amber-950/40 p-3 text-xs text-amber-100">
      {missing.length > 0 && (
        <>
          <p className="font-medium">Not in the exported game:</p>
          <ul className="mt-1 list-disc space-y-1 pl-4">
            {missing.map((text) => <li key={text}>{text}</li>)}
          </ul>
        </>
      )}
      {talks && <p className={missing.length > 0 ? 'mt-2' : undefined}>{LINES_ARE_PUBLIC}</p>}
    </div>
  );
}
