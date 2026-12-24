import { useEffect } from 'react';
import { toast } from 'sonner';
import { readProjectStart } from '@/lib/onboarding/projectStart';
import { useEditorStore } from '@/stores/editorStore';
import { BUILD_LEFT_MESSAGE, isOrchestratorRunLive } from '@/stores/slices/orchestratorSlice';

/**
 * Tell a person who comes back to a project that its game plan is still there (#10663).
 * A project that was just started from a description shows its plan by itself (`useProjectStart`).
 *
 * @param showPlan Opens the dialog that shows the plan. Must be stable.
 */
export function useWaitingPlan(showPlan: () => void): void {
  const projectId = useEditorStore((s) => s.projectId);
  useEffect(() => {
    if (!projectId || readProjectStart(projectId)) return undefined;
    const { orchestratorStatus, orchestratorError } = useEditorStore.getState();
    if (!isOrchestratorRunLive(orchestratorStatus)) return undefined;
    const id = `waiting-plan-${projectId}`;
    toast.info(
      orchestratorError === BUILD_LEFT_MESSAGE ? BUILD_LEFT_MESSAGE
        : orchestratorStatus === 'awaiting_approval' ? 'The plan for your game is still waiting for you.'
          : 'Your game is still being planned.',
      { id, duration: Infinity, action: { label: 'Show it', onClick: showPlan } },
    );
    return () => { toast.dismiss(id); };
  }, [projectId, showPlan]);
}
