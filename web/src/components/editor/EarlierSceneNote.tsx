import { useMemo } from 'react';
import type { OrchestratorPlan } from '@/lib/game-creation/types';
import { loadProjectScenes } from '@/lib/scenes/sceneManager';
import { useEditorStore } from '@/stores/editorStore';

/** Whether the project has a scene with something in it that this plan has not made. */
function hasEarlierScene(projectId: string | null, plan: OrchestratorPlan): boolean {
  const made = new Set(plan.gdd.scenes.map(({ name }) => name));
  try {
    return loadProjectScenes(projectId).scenes.some(({ name, data }) => !made.has(name) && (data?.entities?.length ?? 0) > 0);
  } catch {
    // The list cannot be read, so nothing can be said about it.
    return false;
  }
}

/** After a build: the scene that was open is not gone (#10746). */
export function EarlierSceneNote({ plan, className }: { plan: OrchestratorPlan; className?: string }) {
  const projectId = useEditorStore((s) => s.projectId);
  const isThere = useMemo(() => hasEarlierScene(projectId, plan), [projectId, plan]);
  return isThere ? <p className={className}>Your earlier scene is in the scene list.</p> : null;
}
