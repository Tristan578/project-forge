'use client';

import { useState } from 'react';
import { CloudUpload, Download } from 'lucide-react';
import { Button } from '@spawnforge/ui';
import { canRescueWork, downloadRescuedWork, saveRescuedWork } from '@/lib/projects/rescueWork';
import { useEditorStore } from '@/stores/editorStore';

/** On the pages that take the place of a broken editor: save the project, or download the scene, before it is reloaded (#10789). */
export function RescueWork() {
  const hasProject = useEditorStore((s) => s.projectId !== null);
  const [canRescue] = useState(canRescueWork);
  const [isWorking, setIsWorking] = useState(false);
  const [answer, setAnswer] = useState<{ ok: boolean; message: string } | null>(null);
  if (!canRescue) return null;

  const run = async (rescue: () => Promise<{ ok: boolean; message: string }>) => {
    if (isWorking) return;
    setIsWorking(true);
    setAnswer(null);
    setAnswer(await rescue());
    setIsWorking(false);
  };

  return (
    <div className="mb-4 rounded border border-zinc-700 p-3">
      <p className="text-sm text-zinc-200">Your open scene is still there. Keep your latest changes before you reload.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {hasProject && (
          <Button size="sm" aria-disabled={isWorking} onClick={() => void run(saveRescuedWork)}>
            <CloudUpload size={14} aria-hidden="true" />
            Save project
          </Button>
        )}
        <Button size="sm" variant="outline" aria-disabled={isWorking} onClick={() => void run(downloadRescuedWork)}>
          <Download size={14} aria-hidden="true" />
          Download scene
        </Button>
      </div>
      <p role="status" className={`mt-2 text-xs ${answer && !answer.ok ? 'text-red-300' : 'text-zinc-300'}`}>
        {isWorking ? 'One moment…' : answer?.message}
      </p>
    </div>
  );
}
