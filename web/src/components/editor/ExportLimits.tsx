'use client';

import { useEffect, useMemo, useState } from 'react';
import { missingInExport } from '@/lib/export/missingInExport';
import { conversationsInGame } from '@/lib/publishing/gameContents';
import type { PublicConversation } from '@/lib/publishing/linesArePublic';
import { describeLeftOut } from '@/lib/publishing/reachableScenes';
import { gameOfProject, type GameOfProject } from '@/lib/scenes/gameOfProject';
import { readSceneScripts } from '@/lib/scripting/sceneScripts';
import { useEditorStore } from '@/stores/editorStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { PublicLinesNotice } from './PublicLinesNotice';

const hasSound = (entity: unknown) => typeof entity === 'object' && entity !== null && Boolean((entity as { audioData?: unknown }).audioData);

/** What the exported game consists of, what will be missing in it, and what its players can read, so that its creator knows it first. */
export function ExportLimits({ id }: { id: string }) {
  const scripts = useEditorStore((s) => s.allScripts);
  const audio = useEditorStore((s) => s.entityAudio);
  const sceneId = useEditorStore((s) => s.activeSceneId);
  const scenes = useEditorStore((s) => s.scenes);
  const screens = useUIBuilderStore((s) => s.screens);
  const [conversations, setConversations] = useState<PublicConversation[]>([]);
  const game = useMemo((): GameOfProject | string => {
    // It reads the store itself. These are what it depends on.
    void [scripts, sceneId, scenes];
    try {
      return gameOfProject();
    } catch (error) {
      return error instanceof Error ? error.message : 'The scenes of this project could not be read.';
    }
  }, [scripts, sceneId, scenes]);
  useEffect(() => {
    let isOpen = true;
    // By the function that publishing uses, which asks the engine for the scene.
    void conversationsInGame(sceneId ?? undefined, typeof game === 'string' ? [] : game.others.map(({ scene }) => scene))
      .then((names) => { if (isOpen) setConversations(names); });
    return () => { isOpen = false; };
  }, [sceneId, game]);
  if (typeof game === 'string') return <Note id={id}><p>{game}</p></Note>;

  const { start, others, reach } = game;
  const missing = missingInExport({
    sources: [
      ...Object.values(scripts ?? {}).flatMap(({ enabled, source }) => (enabled ? [source] : [])),
      ...others.flatMap(({ scene }) => readSceneScripts(scene).scripts.map(({ source }) => source)),
    ],
    sounds: Object.keys(audio ?? {}).length + others.flatMap(({ scene }) => (Array.isArray(scene.entities) ? scene.entities : [])).filter(hasSound).length,
    screens, sceneIds: [sceneId ?? null, ...others.map((each) => each.id)], leftOut: describeLeftOut(reach),
  });
  const hasScenes = scenes.length > 1;
  if (!hasScenes && missing.length === 0 && conversations.length === 0) return null;
  return (
    <Note id={id}>
      {hasScenes && (
        <div>
          <p>The game starts with the scene that is open now, &quot;{start.name}&quot;.{others.length === 0 && ' No script opens another scene, so it is the only one in the game.'}</p>
          {others.length > 0 && (
            <>
              <p className="mt-1">{reach.isAnyPossible ? 'A script works out which scene it opens, so these are also in the game:' : 'Scripts open these scenes, so they are also in the game:'}</p>
              <ul className="mt-1 max-h-32 list-disc space-y-1 overflow-y-auto pl-4">{others.map((each) => <li key={each.id}>{each.name}</li>)}</ul>
            </>
          )}
        </div>
      )}
      {missing.length > 0 && (
        <div>
          <p className="font-medium">Not in the exported game:</p>
          <ul className="mt-1 list-disc space-y-1 pl-4">
            {missing.map((text) => <li key={text}>{text}</li>)}
          </ul>
        </div>
      )}
      {conversations.length > 0 && <PublicLinesNotice conversations={conversations} button="Export" isExport />}
    </Note>
  );
}

function Note({ id, children }: { id: string; children: React.ReactNode }) {
  return <div id={id} role="note" className="space-y-2 rounded border border-amber-700/60 bg-amber-950/40 p-3 text-xs text-amber-100">{children}</div>;
}
