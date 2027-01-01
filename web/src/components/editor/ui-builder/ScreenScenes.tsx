'use client';

import { useId, useState } from 'react';
import { screensWithoutScene } from '@/lib/ui/screenScenes';
import { useEditorStore } from '@/stores/editorStore';
import type { UIScreen } from '@/stores/uiBuilderTypes';

interface ScreenScenesProps {
  screen: UIScreen;
  onChange: (sceneIds: string[] | null) => void;
}

/** "Show in": every scene of the project, or chosen ones (#10571). */
export function ScreenScenes({ screen, onChange }: ScreenScenesProps) {
  const scenes = useEditorStore((s) => s.scenes);
  const activeSceneId = useEditorStore((s) => s.activeSceneId);
  const name = useId();
  const { sceneIds } = screen;
  /** What was chosen before "Every scene", by screen, to go back to it. */
  const [chosenBefore, setChosenBefore] = useState<Readonly<Record<string, string[]>>>({});
  const known = new Set(scenes.map(({ id }) => id));
  const hidden = screensWithoutScene([screen], known).length > 0;
  // There is nothing to choose from before the project has a list of scenes.
  const canChoose = scenes.length > 0 || sceneIds !== null;

  const here = activeSceneId === null ? [] : [activeSceneId];
  // Only a hint: the name says it, and the author knows better.
  const isMainMenu = sceneIds === null && scenes.length > 1 && here.length > 0 && /main.?menu|title/i.test(screen.name);
  const showEverywhere = () => {
    if (sceneIds !== null) setChosenBefore({ ...chosenBefore, [screen.id]: sceneIds });
    onChange(null);
  };
  const toggle = (id: string) => {
    const chosen = sceneIds ?? [];
    onChange(chosen.includes(id) ? chosen.filter((other) => other !== id) : [...chosen, id]);
  };

  return (
    <fieldset className="space-y-1">
      <legend className="text-zinc-400">Show in</legend>
      <label className="flex items-center gap-2 text-zinc-300">
        <input type="radio" name={name} checked={sceneIds === null} onChange={showEverywhere} />
        Every scene
      </label>
      <label className="flex items-center gap-2 text-zinc-300">
        <input
          type="radio"
          name={name}
          checked={sceneIds !== null}
          disabled={!canChoose}
          onChange={() => onChange(Object.hasOwn(chosenBefore, screen.id) ? chosenBefore[screen.id] : here)}
        />
        Chosen scenes
      </label>
      {sceneIds !== null && (
        <div className="ml-5 max-h-40 space-y-1 overflow-y-auto">
          {scenes.map((scene) => (
            <label key={scene.id} className="flex items-center gap-2 text-zinc-300">
              <input type="checkbox" checked={sceneIds.includes(scene.id)} onChange={() => toggle(scene.id)} />
              <span className="truncate">{scene.name}</span>
            </label>
          ))}
        </div>
      )}
      {isMainMenu && (
        <p className="text-zinc-400">
          A main menu usually belongs in one scene.{' '}
          <button type="button" onClick={() => onChange(here)} className="text-blue-400 hover:text-blue-300">
            Show it only in this scene
          </button>
        </p>
      )}
      {hidden && (
        <p role="status" className="text-amber-300">
          This screen shows in no scene.{' '}
          {sceneIds !== null && sceneIds.length > 0 && 'The scene it was set to was deleted, or is not in this browser. '}
          Choose a scene, or every scene.
        </p>
      )}
    </fieldset>
  );
}
