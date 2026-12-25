'use client';

import { useState } from 'react';
import { Button, cn } from '@spawnforge/ui';
import { useEditorStore } from '@/stores/editorStore';
import { PublishDialog } from './PublishDialog';
import { TOUCH_AREA } from './touchArea';

/** In the top bar of both layouts (#10653). Without a project it still opens the dialog, which says what is needed. */
export function PublishButton() {
  const isEdit = useEditorStore((s) => s.engineMode === 'edit');
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        className={cn(TOUCH_AREA, 'px-2 text-xs')}
        disabled={!isEdit}
        title={isEdit ? 'Save this game and share it with a link' : 'Stop the game first, then publish'}
        onClick={() => setIsOpen(true)}
      >
        Publish
      </Button>
      {isOpen && <PublishDialog onClose={() => setIsOpen(false)} />}
    </>
  );
}
