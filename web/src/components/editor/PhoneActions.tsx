'use client';

import { FilePlus, Redo2, Undo2 } from 'lucide-react';
import { useNewScene } from '@/hooks/useNewScene';
import { useEditorStore } from '@/stores/editorStore';

const LOOK = 'flex h-11 w-11 items-center justify-center rounded text-zinc-300 active:bg-zinc-700 disabled:opacity-30';

/** What the toolbar of a wide window has and the two bars of a phone have no room for (#10675). */
export function PhoneActions() {
  const isEdit = useEditorStore((s) => s.engineMode === 'edit');
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const canUndo = useEditorStore((s) => s.canUndo);
  const canRedo = useEditorStore((s) => s.canRedo);
  const { newScene, NewSceneQuestion } = useNewScene();
  if (!isEdit) return null;
  return (
    <>
      <div role="toolbar" aria-label="Scene actions" className="absolute left-2 top-2 flex rounded bg-zinc-900/80">
        <button type="button" onClick={undo} disabled={!canUndo} aria-label="Undo" title="Undo" className={LOOK}><Undo2 size={18} /></button>
        <button type="button" onClick={redo} disabled={!canRedo} aria-label="Redo" title="Redo" className={LOOK}><Redo2 size={18} /></button>
        <button type="button" onClick={() => void newScene()} aria-label="New Scene" title="New Scene" className={LOOK}><FilePlus size={18} /></button>
      </div>
      <NewSceneQuestion />
    </>
  );
}
