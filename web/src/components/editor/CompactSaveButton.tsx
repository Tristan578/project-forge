'use client';

import { useCallback, useEffect, useRef } from 'react';
import { CloudCheck, CloudOff, Loader2, Save } from 'lucide-react';
import { Button, cn } from '@spawnforge/ui';
import { saveOpenProject } from '@/lib/projects/saveOpenProject';
import { isPublishing } from '@/lib/publishing/publishProject';
import { useEditorStore } from '@/stores/editorStore';
import { SaveStatus, useSaveState } from './SaveStatus';
import { TOUCH_AREA } from './touchArea';

const LOOK = {
  saving: [Loader2, 'Saving…'],
  failed: [CloudOff, 'Save again'],
  saved: [CloudCheck, 'Saved'],
  unsaved: [Save, 'Save'],
} as const;

/**
 * Save for the small top bar, where there is no toolbar (#10662). One control says both what it does and
 * how the project stands. Nothing without a project, or while the game runs, when the engine
 * would hand over the running game.
 */
export function CompactSaveButton() {
  const isShown = useEditorStore((s) => s.projectId !== null && s.engineMode === 'edit');
  const state = useSaveState();
  // From the press on: `saving` is only there once the engine has answered.
  const isAsked = useRef(false);

  const save = useCallback(() => {
    // Publishing has just saved the project itself.
    if (!isShown || isAsked.current || state === 'saving' || isPublishing()) return;
    isAsked.current = true;
    void saveOpenProject().finally(() => { isAsked.current = false; });
  }, [isShown, state]);

  // A tablet can have a keyboard. The toolbar has this shortcut on wide screens.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 's') return;
      // Also when there is nothing to save now: the browser would offer to save the page.
      event.preventDefault();
      if (!event.repeat) save();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [save]);

  if (!isShown) return null;
  const [Icon, text] = LOOK[state];
  return (
    <>
      <Button
        variant={state === 'unsaved' || state === 'failed' ? 'outline' : 'ghost'}
        size="sm"
        className={cn(TOUCH_AREA, 'gap-1 px-1.5 text-xs')}
        aria-disabled={state === 'saving'}
        onClick={save}
      >
        <Icon size={13} className={state === 'saving' ? 'animate-spin' : ''} aria-hidden="true" />
        {text}
      </Button>
      <span className="sr-only"><SaveStatus /></span>
    </>
  );
}
