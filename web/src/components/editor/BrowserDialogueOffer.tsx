'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import { readBrowserDialogue } from '@/lib/scenes/sceneDialogue';
import { safeGetItem, safeSetItem } from '@/lib/storage/safeLocalStorage';
import { useDialogueStore, type DialogueTree } from '@/stores/dialogueStore';
import { useEditorStore } from '@/stores/editorStore';

const dismissedKey = (projectId: string | null) => `forge:old-dialogue-dismissed:${projectId ?? 'unsaved'}`;

/** What the conversation opens with. Many are called "New Dialogue", so the name says little. */
function firstLine(tree: DialogueTree): string {
  const start = tree.nodes.find((node) => node.id === tree.startNodeId);
  const line = [start, ...tree.nodes].find((node) => node?.type === 'text' && node.text);
  return line?.type === 'text' ? line.text.slice(0, 120) : '';
}

function describeOffer(count: number): string {
  if (count === 0) return 'Some conversations from before could not be read.';
  if (count === 1) return '1 conversation from before is saved in this browser. Choose whether to add it to this scene.';
  return `${count} conversations from before are saved in this browser. Choose which to add to this scene.`;
}

interface BrowserDialogueOfferProps {
  /** Gets the focus when the offer goes away. */
  treeList: RefObject<HTMLSelectElement | null>;
}

/**
 * Offers the dialogue trees that this browser kept for all projects together, before
 * trees were saved with a scene (#10562). They can belong to any project, so none is
 * added until the author picks it, and the stored copy stays.
 */
export function BrowserDialogueOffer({ treeList }: BrowserDialogueOfferProps) {
  const dialogueTrees = useDialogueStore((s) => s.dialogueTrees);
  const loadedTrees = useDialogueStore((s) => s.loadedTrees);
  const selectedTreeId = useDialogueStore((s) => s.selectedTreeId);
  const addTrees = useDialogueStore((s) => s.addTrees);
  const projectId = useEditorStore((s) => s.projectId);
  // Nothing writes to the stored copy any more, so one read is enough.
  const [{ trees, unreadable }] = useState(readBrowserDialogue);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [result, setResult] = useState('');
  /** What the author chose; until then the offer is open when the scene has no trees. */
  const [toggled, setToggled] = useState<boolean | null>(null);
  /** What the author chose since the panel opened, by project; before that, storage says. */
  const [dismissals, setDismissals] = useState<Readonly<Record<string, boolean>>>({});
  const summary = useRef<HTMLElement>(null);
  const focusSummary = useRef(false);

  // Another scene was opened. What was said and picked was about the last one.
  const [scene, setScene] = useState(loadedTrees);
  if (scene !== loadedTrees) {
    setScene(loadedTrees);
    setPicked(new Set());
    setResult('');
    setToggled(null);
  }

  // The summary is not there yet when the offer is asked for again.
  useEffect(() => {
    if (!focusSummary.current) return;
    focusSummary.current = false;
    summary.current?.focus();
  });

  // A tree keeps its id when it is added, so that scripts and triggers still find it.
  const offered = Object.values(trees).filter((tree) => !Object.hasOwn(dialogueTrees, tree.id));
  const chosen = offered.filter((tree) => picked.has(tree.id));
  const open = toggled ?? Object.keys(dialogueTrees).length === 0;
  const key = dismissedKey(projectId);
  const dismissed = Object.hasOwn(dismissals, key) ? dismissals[key] : safeGetItem(key) === '1';

  const setDismissed = (value: boolean) => {
    safeSetItem(key, value ? '1' : '0');
    setDismissals({ ...dismissals, [key]: value });
  };
  const toggle = (id: string) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    setPicked(next);
    setResult('');
  };
  const add = () => {
    addTrees(chosen);
    setPicked(new Set());
    setToggled(true);
    setResult(chosen.length === 1
      ? `Added "${chosen[0].name || 'Untitled'}" to this scene.`
      : `Added ${chosen.length} conversations to this scene.`);
    // The button is about to be disabled or gone, and would take the focus with it.
    (chosen.length === offered.length && !unreadable ? treeList : summary).current?.focus();
  };

  let offer = null;
  if (dismissed) {
    offer = (offered.length > 0 || unreadable) && selectedTreeId === null && (
      <button
        type="button"
        onClick={() => { setDismissed(false); setToggled(true); focusSummary.current = true; }}
        className="mb-3 text-[10px] text-blue-400 hover:text-blue-300"
      >
        Show conversations from before
      </button>
    );
  } else if (offered.length > 0 || unreadable) {
    offer = (
      <details open={open} className="mb-3 rounded border border-zinc-700 bg-zinc-800/30 px-2 py-1.5 text-xs text-zinc-300">
        <summary
          ref={summary}
          className="cursor-pointer"
          onClick={(event) => { event.preventDefault(); setToggled(!open); }}
        >
          {describeOffer(offered.length)}
        </summary>
        {unreadable && (
          <p className="mt-2 text-amber-300">What could not be read is still stored in this browser.</p>
        )}
        {offered.length > 0 && (
          <>
            <p className="mt-2 text-zinc-400">
              Each scene has its own conversations. Repeat this in every scene that uses one.
            </p>
            <ul className="my-2 max-h-48 space-y-1.5 overflow-y-auto">
              {offered.map((tree) => (
                <li key={tree.id}>
                  <label className="flex items-start gap-2">
                    <input type="checkbox" checked={picked.has(tree.id)} onChange={() => toggle(tree.id)} className="mt-0.5" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{tree.name || 'Untitled'}</span>{' '}
                      <span className="block truncate text-[10px] text-zinc-400">{firstLine(tree)}</span>
                    </span>{' '}
                    <span className="shrink-0 text-[10px] text-zinc-400">
                      {tree.nodes.length === 1 ? '1 node' : `${tree.nodes.length} nodes`}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="mt-2 flex gap-2">
          {offered.length > 0 && (
            <button
              type="button"
              onClick={add}
              disabled={chosen.length === 0}
              className="rounded bg-blue-600 px-2 py-1 text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Add to this scene
            </button>
          )}
          <button
            type="button"
            onClick={() => { setDismissed(true); setResult(''); treeList.current?.focus(); }}
            className="rounded bg-zinc-700 px-2 py-1 hover:bg-zinc-600"
          >
            Hide in this project
          </button>
        </div>
      </details>
    );
  }

  return (
    <>
      {/* Always there, because a screen reader announces only a change to it. */}
      <p role="status" className={result ? 'mb-2 text-[10px] text-zinc-400' : 'sr-only'}>{result}</p>
      {offer}
    </>
  );
}
