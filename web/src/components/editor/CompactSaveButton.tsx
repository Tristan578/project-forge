'use client';

import { useEffect } from 'react';
import { CloudCheck, CloudOff, Loader2, Save } from 'lucide-react';
import { Button } from '@spawnforge/ui';
import { saveOpenProject } from '@/lib/projects/saveOpenProject';
import { useEditorStore } from '@/stores/editorStore';
import { SaveStatus } from './SaveStatus';

/**
 * Save for the small top bar, where there is no toolbar (#10662). One control says both what it does and
 * how the project stands. Nothing without a project, or while the game runs, when the engine
 * would hand over the running game.
 */
export function CompactSaveButton() {
  const isShown = useEditorStore((s) => s.projectId !== null && s.engineMode === 'edit');
  const status = useEditorStore((s) => s.cloudSaveStatus);
  const isSaved = useEditorStore((s) => !s.sceneModified && !s.cloudModified && s.lastCloudSave !== null);

  // A tablet can have a keyboard. The toolbar has this shortcut on wide screens.
  useEffect(() => {
    if (!isShown) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 's') return;
      event.preventDefault();
      void saveOpenProject();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isShown]);

  if (!isShown) return null;
  const [Icon, text] = status === 'saving' ? [Loader2, 'Saving…'] as const
    : status === 'error' ? [CloudOff, 'Save again'] as const
      : isSaved ? [CloudCheck, 'Saved'] as const : [Save, 'Save'] as const;
  return (
    <>
      <Button
        variant={status !== 'saving' && !isSaved ? 'outline' : 'ghost'}
        size="sm"
        // As high as a finger needs, like `PublishButton` beside it.
        className="relative h-7 min-h-0 shrink-0 gap-1 px-1.5 text-xs after:absolute after:inset-x-0 after:-inset-y-2 sm:after:hidden"
        aria-disabled={status === 'saving'}
        onClick={() => { if (status !== 'saving') void saveOpenProject(); }}
      >
        <Icon size={13} className={status === 'saving' ? 'animate-spin' : ''} aria-hidden="true" />
        {text}
      </Button>
      <span className="sr-only"><SaveStatus /></span>
    </>
  );
}
