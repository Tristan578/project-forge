'use client';

import { useEffect, useState } from 'react';
import { missingInExport } from '@/lib/export/missingInExport';
import { conversationsInGame } from '@/lib/publishing/gameContents';
import type { PublicConversation } from '@/lib/publishing/linesArePublic';
import { useEditorStore } from '@/stores/editorStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { PublicLinesNotice } from './PublicLinesNotice';

/** What will be missing in the exported game, and what its players can read, so that its creator knows it first. */
export function ExportLimits({ id }: { id: string }) {
  const scripts = useEditorStore((s) => s.allScripts);
  const audio = useEditorStore((s) => s.entityAudio);
  const sceneId = useEditorStore((s) => s.activeSceneId);
  const screens = useUIBuilderStore((s) => s.screens);
  const [conversations, setConversations] = useState<PublicConversation[]>([]);
  useEffect(() => {
    let isOpen = true;
    // By the function that publishing uses, which asks the engine for the scene.
    void conversationsInGame(sceneId ?? undefined).then((names) => { if (isOpen) setConversations(names); });
    return () => { isOpen = false; };
  }, [sceneId]);
  const missing = missingInExport({
    scripts: scripts ?? {}, sounds: Object.keys(audio ?? {}).length, screens, sceneId: sceneId ?? null,
  });
  if (missing.length === 0 && conversations.length === 0) return null;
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
      {conversations.length > 0 && (
        <div className={missing.length > 0 ? 'mt-2' : undefined}><PublicLinesNotice conversations={conversations} button="Export" isExport /></div>
      )}
    </div>
  );
}
