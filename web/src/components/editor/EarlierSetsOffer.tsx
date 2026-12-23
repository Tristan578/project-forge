'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { addEarlierSet, hideEarlierSets, offeredSets, type EarlierOffer } from '@/lib/scenes/projectSet';
import { SceneListError } from '@/lib/scenes/sceneListTab';
import { showError } from '@/lib/toast';
import { useDialogueStore } from '@/stores/dialogueStore';
import { useEarlierSetsStore } from '@/stores/earlierSetsStore';
import { useEditorStore } from '@/stores/editorStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';

const STORAGE_FAILED = 'This could not be stored, so nothing was changed. Free up browser storage and try again.';

/**
 * Offers the menus and conversations that scenes in this browser had of their own, before
 * they belonged to the project (#10571). None is added until the author asks for it.
 */
export function EarlierSetsOffer() {
  const sets = useEarlierSetsStore((s) => s.sets);
  const hidden = useEarlierSetsStore((s) => s.hidden);
  const screens = useUIBuilderStore((s) => s.screens);
  const trees = useDialogueStore((s) => s.dialogueTrees);
  const projectId = useEditorStore((s) => s.projectId);
  const scenes = useEditorStore((s) => s.scenes);
  const activeSceneId = useEditorStore((s) => s.activeSceneId);
  const [result, setResult] = useState('');
  const statusRef = useRef<HTMLParagraphElement>(null);
  const offerRef = useRef<HTMLDivElement>(null);
  // The button that was pressed is gone afterwards, and the focus with it.
  const moveFocus = useRef(false);
  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    (offerRef.current?.querySelector('button') ?? statusRef.current)?.focus();
  });
  // What was said was about the last project.
  const [project, setProject] = useState(projectId);
  if (project !== projectId) {
    setProject(projectId);
    setResult('');
  }
  // Which of them the project does not have depends on what it has now.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `offeredSets` reads these three stores
  const offers = useMemo(() => (sets.length === 0 ? [] : offeredSets({ activeSceneId, scenes })), [sets, screens, trees, activeSceneId, scenes]);

  const store = (change: () => void) => {
    try {
      change();
      moveFocus.current = true;
    } catch (error) {
      console.error('[Scenes] The offer of earlier menus could not be stored:', error);
      showError(error instanceof SceneListError ? error.message : STORAGE_FAILED);
    }
  };
  const add = ({ sceneId, sceneName, isGone, ofProject }: EarlierOffer) => store(() => {
    const { twice, checkScripts } = addEarlierSet(sceneId, projectId);
    setResult((ofProject ? 'Added.' : `Added. Screens show in ${isGone ? 'every scene' : `"${sceneName}"`}.`)
      + (twice.length > 0 ? ` Your project has other versions of ${twice.length}, and keeps both.` : '')
      + (checkScripts ? ' Check the scripts of that scene: some name a conversation that is now there twice.' : ''));
  });

  let offer = null;
  if (offers.length > 0 && hidden) {
    offer = (
      <button type="button" onClick={() => store(() => hideEarlierSets(false, projectId))} className="mb-3 text-[10px] text-blue-400 hover:text-blue-300">
        Show menus and conversations from other scenes
      </button>
    );
  } else if (offers.length > 0) {
    offer = (
      <section aria-label="From your other scenes" className="mb-3 rounded border border-zinc-700 bg-zinc-800/30 px-2 py-1.5 text-xs text-zinc-300">
        <p>This browser has menus or conversations from other scenes, or from an earlier version. Your project does not have these:</p>
        <ul className="my-2 max-h-48 space-y-2 overflow-y-auto">
          {offers.map((item, index) => (
            <li key={`${item.sceneId}-${index}`} className="flex items-start gap-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{item.sceneName}</span>{' '}
                <span className="block break-words text-[10px] text-zinc-400">{item.names.slice(0, 10).join(', ')}{item.names.length > 10 && ` and ${item.names.length - 10} more`}</span>
                {item.isGone && <span className="block text-[10px] text-amber-400"> This scene is not in the project, so its screens will show in every scene.</span>}
                {item.overlaps && <span className="block text-[10px] text-amber-400"> Your project has another version of a screen that shows there too. Both can show on top of each other.</span>}
              </span>
              <button
                type="button"
                aria-label={`Add to this project: ${item.sceneName}`}
                onClick={() => add(item)}
                className="shrink-0 rounded bg-blue-600 px-2 py-1 text-white hover:bg-blue-500"
              >
                Add to this project
              </button>
            </li>
          ))}
        </ul>
        <button type="button" onClick={() => store(() => hideEarlierSets(true, projectId))} className="rounded bg-zinc-700 px-2 py-1 hover:bg-zinc-600">
          Not now
        </button>
      </section>
    );
  }

  if (sets.length === 0 && result === '') return null;
  return (
    <>
      {/* There before it says anything, because a screen reader announces only a change to it. */}
      <p ref={statusRef} tabIndex={-1} role="status" className={result ? 'mb-2 text-[10px] text-zinc-400' : 'sr-only'}>{result}</p>
      <div ref={offerRef}>{offer}</div>
    </>
  );
}
