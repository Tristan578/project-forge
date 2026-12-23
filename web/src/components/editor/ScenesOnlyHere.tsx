'use client';

import { useState } from 'react';
import { Button } from '@spawnforge/ui';
import { addSceneFromHere, deleteSceneHere } from '@/lib/scenes/scenesOnlyHere';
import { showError } from '@/lib/toast';
import { useEditorStore } from '@/stores/editorStore';
import { useScenesOnlyHereStore } from '@/stores/scenesOnlyHereStore';

/** Offers the versions of scenes that this browser has and the project does not (#10600). */
export function ScenesOnlyHere({ busy }: { busy: boolean }) {
  const scenes = useScenesOnlyHereStore((s) => s.scenes);
  const projectId = useEditorStore((s) => s.projectId);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [result, setResult] = useState('');

  const change = (action: () => string, failure: string) => {
    try {
      setResult(action());
    } catch (error) {
      console.error('[Scenes] A scene that only this browser has could not be changed:', error);
      showError(failure);
    }
    setConfirming(null);
  };

  if (projectId === null || (scenes.length === 0 && result === '')) return null;
  return (
    <section aria-label="Only in this browser" className="border-t border-[var(--sf-border)] px-4 py-3 text-xs">
      <p role="status" className={result ? 'mb-2 text-[var(--sf-text-secondary)]' : 'sr-only'}>{result}</p>
      {scenes.length > 0 && (
        <>
          <h3 className="font-semibold text-[var(--sf-text)]">Only in this browser</h3>
          <p className="mt-1 text-[var(--sf-text-secondary)]">
            The project was saved somewhere else, without these versions. They are not part of it until you add them.
          </p>
          <ul className="mt-2 max-h-40 space-y-2 overflow-y-auto">
            {scenes.map(({ id, name, updatedAt }) => (
              <li key={id} className="flex items-center gap-2">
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
                    <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>Keep</Button>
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
                    <Button size="sm" variant="ghost" aria-label={`Delete: ${name}`} onClick={() => setConfirming(id)}>Delete</Button>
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
