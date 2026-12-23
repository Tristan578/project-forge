'use client';

import { useEffect, useRef, useState } from 'react';
import { Button, InlineAlert } from '@spawnforge/ui';
import { downloadSceneFile } from '@/lib/sceneFile';
import { addSceneFromHere, deleteSceneHere, retryKeepingScenes } from '@/lib/scenes/scenesOnlyHere';
import { SceneListError } from '@/lib/scenes/sceneListTab';
import { showError } from '@/lib/toast';
import { useEditorStore } from '@/stores/editorStore';
import { useScenesOnlyHereStore } from '@/stores/scenesOnlyHereStore';

/** Offers the versions of scenes that this browser has and the project does not (#10600). */
export function ScenesOnlyHere({ busy }: { busy: boolean }) {
  const scenes = useScenesOnlyHereStore((s) => s.scenes);
  const withoutRoom = useScenesOnlyHereStore((s) => s.withoutRoom);
  const projectId = useEditorStore((s) => s.projectId);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [result, setResult] = useState('');
  const statusRef = useRef<HTMLParagraphElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // The button that was pressed is gone afterwards, and the focus with it. `keep` names the row that stays.
  const moveFocus = useRef<{ keep: string | null } | null>(null);
  useEffect(() => {
    const target = moveFocus.current;
    if (!target) return;
    moveFocus.current = null;
    const row = target.keep === null ? null : listRef.current?.querySelector(`[data-scene="${CSS.escape(target.keep)}"]`);
    // In a question, the answer that deletes nothing comes last.
    const buttons = (row ?? listRef.current)?.querySelectorAll('button');
    (row ? buttons?.[buttons.length - 1] : buttons?.[0] ?? statusRef.current)?.focus();
  });

  const change = (action: () => string, failure: string) => {
    try {
      setResult(action());
      moveFocus.current = { keep: null };
    } catch (error) {
      console.error('[Scenes] A scene that only this browser has could not be changed:', error);
      showError(error instanceof SceneListError ? error.message : failure);
    }
    setConfirming(null);
  };

  if (projectId === null || (scenes.length === 0 && withoutRoom.length === 0 && result === '')) return null;
  return (
    <section aria-label="Only in this browser" className="border-t border-[var(--sf-border)] px-4 py-3 text-xs">
      <p ref={statusRef} tabIndex={-1} role="status" className={result ? 'mb-2 text-[var(--sf-text-secondary)]' : 'sr-only'}>{result}</p>
      {withoutRoom.length > 0 && (
        <InlineAlert variant="warning" className="mb-3">
          <p>
            This browser holds another version, with changes that the project does not have, of the scenes below. There is no room to keep it next to the project&apos;s.
            Until there is, you cannot leave the open scene, and a save leaves these versions out.
          </p>
          <ul className="my-2 space-y-2">
            {withoutRoom.map(({ id, name, data, updatedAt }) => (
              <li key={id} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate">{name} ({new Date(updatedAt).toLocaleString()})</span>
                <Button size="sm" variant="outline" aria-label={`Download that version: ${name}`} onClick={() => downloadSceneFile(JSON.stringify(data), `${name} (this browser)`)}>
                  Download
                </Button>
              </li>
            ))}
          </ul>
          <p>Free up browser storage, for example by deleting old checkpoints below, then:</p>
          <Button
            size="sm" className="mt-2" disabled={busy}
            onClick={() => change(
              () => (retryKeepingScenes(projectId)
                ? 'Kept in this browser. If the open scene has changes, save it or download it as a file. Then reload the page to get the project\'s other scenes.'
                : 'Kept in this browser. You can leave the open scene again.'),
              'There is still not enough room. Nothing was changed.',
            )}
          >
            Try again
          </Button>
        </InlineAlert>
      )}
      {scenes.length > 0 && (
        <>
          <h3 className="font-semibold text-[var(--sf-text)]">Only in this browser</h3>
          <p className="mt-1 text-[var(--sf-text-secondary)]">
            The project was saved somewhere else, without these versions. They are not part of it until you add them.
          </p>
          <ul ref={listRef} className="mt-2 max-h-40 space-y-2 overflow-y-auto">
            {scenes.map(({ id, name, updatedAt }) => (
              <li key={id} data-scene={id} className="flex items-center gap-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[var(--sf-text)]">{name}</span>{' '}
                  <span className="block text-[10px] text-[var(--sf-text-secondary)]">{new Date(updatedAt).toLocaleString()}</span>
                </span>
                {confirming === id ? (
                  <>
                    <Button
                      size="sm" variant="destructive" disabled={busy} aria-label={`Delete for good: ${name}`}
                      onClick={() => change(() => {
                        deleteSceneHere(projectId, id);
                        return `"${name}" was deleted from this browser.`;
                      }, 'The scene could not be deleted. Try again.')}
                    >
                      Delete for good
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => { setConfirming(null); moveFocus.current = { keep: id }; }}>Keep</Button>
                  </>
                ) : (
                  <>
                    <Button
                      size="sm" disabled={busy} aria-label={`Add as a scene: ${name}`}
                      onClick={() => change(
                        () => `Added as "${addSceneFromHere(projectId, id)}". Save the project to store it in the cloud.`,
                        'The scene could not be added. It is still here. Wait until the engine has loaded, or free up browser storage, and try again.',
                      )}
                    >
                      Add as a scene
                    </Button>
                    <Button size="sm" variant="ghost" aria-label={`Delete: ${name}`} onClick={() => { setConfirming(id); moveFocus.current = { keep: id }; }}>Delete</Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
