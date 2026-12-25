'use client';

import { useEffect } from 'react';
import { Button, Dialog, Z_INDEX } from '@spawnforge/ui';
import { isLeavingOnPurpose, leaveOnPurpose } from '@/lib/navigation/leaveOnPurpose';
import { askBeforeLosingWork, hasUnsavedMark } from '@/lib/projects/unsavedWork';
import { useEditorStore } from '@/stores/editorStore';
import { useUnsavedWorkStore } from '@/stores/unsavedWorkStore';

/** A link that takes this tab somewhere else, if the click follows one. */
function linkAway(event: MouseEvent): HTMLAnchorElement | null {
  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return null;
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
  if (!link || (link.target !== '' && link.target !== '_self') || link.hasAttribute('download')) return null;
  const { protocol, origin, pathname } = new URL(link.href, window.location.href);
  if (!protocol.startsWith('http') || (origin === window.location.origin && pathname === window.location.pathname)) return null;
  return link;
}

/** Asks before unsaved work is lost: shows the question of `askBeforeLosingWork`, and watches the tab and the links. */
export function UnsavedWorkGuard() {
  const question = useUnsavedWorkStore((s) => s.question);
  const hasProject = useEditorStore((s) => s.projectId !== null);
  // A save during Play would hold what the game has done to the scene.
  const canSave = useEditorStore((s) => s.engineMode === 'edit');

  useEffect(() => {
    // The browser shows words of its own, and has no button to save.
    const onUnload = (event: BeforeUnloadEvent) => {
      if (!isLeavingOnPurpose() && hasUnsavedMark('project')) event.preventDefault();
    };
    const onClick = (event: MouseEvent) => {
      if (isLeavingOnPurpose() || !hasUnsavedMark('project')) return;
      const link = linkAway(event);
      if (!link) return;
      event.preventDefault();
      event.stopPropagation();
      void Promise.resolve(askBeforeLosingWork('project')).then((goesOn) => { if (goesOn) leaveOnPurpose(() => link.click()); });
    };
    window.addEventListener('beforeunload', onUnload);
    // Before the links of the app, which go on without loading a page.
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      document.removeEventListener('click', onClick, true);
      // Nobody is left to answer.
      useUnsavedWorkStore.getState().question?.answer('cancel');
    };
  }, []);

  if (!question) return null;
  const { scope, answer } = question;
  return (
    // Above the template gallery and the welcome window, which ask, too.
    <div className="relative" style={{ zIndex: Z_INDEX.tooltips }}>
      <Dialog
        open
        onClose={() => answer('cancel')}
        title="Save your changes first?"
        actions={(
          <>
            <Button variant="ghost" onClick={() => answer('cancel')}>Cancel</Button>
            <Button variant="destructive" onClick={() => answer('lose')}>Go on without saving</Button>
            {canSave && <Button onClick={() => answer('save')}>{hasProject ? 'Save first' : 'Download first'}</Button>}
          </>
        )}
      >
        <p className="text-sm">
          {scope === 'scene' ? 'The open scene has changes that are not saved, and another one would take its place.' : 'This project has changes that are not saved.'}
          {' '}Without saving they are lost.
          {!canSave && ' To save them, cancel and stop the game first.'}
          {canSave && !hasProject && ' This scene is not in a project, so it is saved as a file.'}
        </p>
      </Dialog>
    </div>
  );
}
