'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { Button, Dialog } from '@spawnforge/ui';
import { hearHistoryStepsFirst } from '@/lib/navigation/historySteps';
import { isLeavingOnPurpose, leaveOnPurpose } from '@/lib/navigation/leaveOnPurpose';
import { hasDraftsToLose } from '@/lib/scripting/scriptDrafts';
import { askBeforeLosingWork, hasUnsavedMark } from '@/lib/projects/unsavedWork';
import { useEditorStore } from '@/stores/editorStore';
import { useUnsavedWorkStore } from '@/stores/unsavedWorkStore';
import { OverEverything } from './OverEverything';

/** A link that takes this tab somewhere else, if the click follows one. */
function linkAway(event: MouseEvent): HTMLAnchorElement | null {
  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return null;
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
  if (!link || (link.target !== '' && link.target !== '_self') || link.hasAttribute('download')) return null;
  const { protocol, origin, pathname } = new URL(link.href, window.location.href);
  if (!protocol.startsWith('http') || (origin === window.location.origin && pathname === window.location.pathname)) return null;
  return link;
}

/** Where the tab is in its history. Not every browser says. */
const historyIndex = (): number | undefined =>
  (window as { navigation?: { currentEntry: { index: number } | null } }).navigation?.currentEntry?.index;

/**
 * Back and Forward within the app load no page, so the browser does not ask. They have happened when
 * the page hears of it: go to where the author was, ask, and go again when they agree.
 */
function watchHistory(): () => void {
  let index = historyIndex();
  const { pathname } = window.location;
  let isAsking = false;
  let isReturning = false;
  const onPopState = (event: PopStateEvent) => {
    if (window.location.pathname === pathname) {
      index = historyIndex();
      // The app has never heard of the step away.
      if (isReturning) event.stopImmediatePropagation();
      isReturning = false;
      return;
    }
    if (isLeavingOnPurpose() || !(isAsking || hasUnsavedMark('project'))) return;
    event.stopImmediatePropagation();
    const now = historyIndex();
    // Before Chrome and Edge 102, Firefox 147 and Safari 26.2 the browser does not say. Every step is then
    // taken for Back, which most are. After Forward the address can then be another than the page's.
    const steps = (now !== undefined && index !== undefined && now - index) || -1;
    isReturning = true;
    window.history.go(-steps);
    if (isAsking) return;
    isAsking = true;
    void Promise.resolve(askBeforeLosingWork('project')).then((goesOn) => {
      isAsking = false;
      if (goesOn) leaveOnPurpose(() => window.history.go(steps));
    });
  };
  return hearHistoryStepsFirst(onPopState);
}

/** Asks before unsaved work is lost: shows the question of `askBeforeLosingWork`, and watches the tab, its history and the links. */
export function UnsavedWorkGuard() {
  const question = useUnsavedWorkStore((s) => s.question);
  const hasProject = useEditorStore((s) => s.projectId !== null);
  const isEditing = useEditorStore((s) => s.engineMode === 'edit');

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
    useUnsavedWorkStore.setState({ isWatched: true });
    window.addEventListener('beforeunload', onUnload);
    // Before the links of the app, which go on without loading a page.
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      document.removeEventListener('click', onClick, true);
      // Nobody is left to answer.
      useUnsavedWorkStore.setState({ isWatched: false });
      useUnsavedWorkStore.getState().question?.answer('cancel');
    };
  }, []);

  // Another project can take the place of this one without a new guard.
  const pathname = usePathname();
  useEffect(() => watchHistory(), [pathname]);

  if (!question) return null;
  const { scope, asker, answer } = question;
  const isAssistant = asker === 'assistant';
  return (
    <OverEverything>
      <Dialog
        open
        onClose={() => answer('cancel')}
        title="Save your changes first?"
        actions={(
          <>
            <Button variant="ghost" onClick={() => answer('cancel')}>Cancel</Button>
            <Button variant="destructive" onClick={() => answer('lose')}>Go on without saving</Button>
            <Button onClick={() => answer('save')}>{hasProject ? 'Save first' : 'Download first'}</Button>
          </>
        )}
      >
        <p className="text-sm">
          {scope === 'scene'
            ? `The open scene has changes that are not saved, and ${isAssistant ? 'the assistant wants to put another one in its place' : 'another one would take its place'}.`
            : `This project has changes that are not saved${isAssistant ? ', and the assistant wants to replace them' : ''}.`}
          {' '}Without saving they are lost.
          {!isEditing && ' The scene is saved as it was before Play.'}
          {!isEditing && hasDraftsToLose() && ' Script code can only be saved after Stop, so cancel and stop the game first to keep it.'}
          {!hasProject && ' This scene is not in a project, so it is saved as a file.'}
        </p>
      </Dialog>
    </OverEverything>
  );
}
