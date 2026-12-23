'use client';

import { useState } from 'react';
import { readBrowserDialogue } from '@/lib/scenes/sceneDialogue';
import { useDialogueStore } from '@/stores/dialogueStore';

/**
 * Offers the dialogue trees that this browser kept for all projects together, before
 * trees were saved with a scene (#10562). They can belong to any project, so none is
 * added until the author picks it, and the stored copy stays.
 */
export function BrowserDialogueOffer() {
  const dialogueTrees = useDialogueStore((s) => s.dialogueTrees);
  const addTrees = useDialogueStore((s) => s.addTrees);
  // Nothing writes to the stored copy any more, so one read is enough.
  const [{ trees, unreadable }] = useState(readBrowserDialogue);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());

  // A tree keeps its id when it is added, so that scripts and triggers still find it.
  const offered = Object.values(trees).filter((tree) => !Object.hasOwn(dialogueTrees, tree.id));
  if (offered.length === 0 && !unreadable) return null;
  const chosen = offered.filter((tree) => picked.has(tree.id));

  const toggle = (id: string) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    setPicked(next);
  };
  const add = () => {
    addTrees(chosen);
    setPicked(new Set());
  };

  return (
    <details className="mb-3 rounded border border-zinc-700 bg-zinc-800/30 px-2 py-1.5 text-xs text-zinc-300">
      <summary className="cursor-pointer">Conversations saved in this browser before they belonged to a project</summary>
      {unreadable && (
        <p className="mt-2 text-amber-300">Some of them could not be read. They are still stored in this browser.</p>
      )}
      {offered.length > 0 && (
        <>
          <ul className="my-2 max-h-48 space-y-1 overflow-y-auto">
            {offered.map((tree) => (
              <li key={tree.id}>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={picked.has(tree.id)} onChange={() => toggle(tree.id)} />
                  <span className="truncate">{tree.name || 'Untitled'}</span>
                  <span className="ml-auto shrink-0 text-[10px] text-zinc-400">{tree.nodes.length} nodes</span>
                </label>
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={add}
            disabled={chosen.length === 0}
            className="rounded bg-blue-600 px-2 py-1 text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Add to this project
          </button>
        </>
      )}
    </details>
  );
}
