import { useEffect } from 'react';
import { toast } from 'sonner';
import { readProjectStart } from '@/lib/onboarding/projectStart';
import { useEditorStore } from '@/stores/editorStore';
import { BUILD_LEFT_MESSAGE, type OrchestratorSlice } from '@/stores/slices/orchestratorSlice';

export const PLANNING_FAILED_AWAY = 'Your game could not be planned while you were away.';

function describeReturnedPlan({ orchestratorStatus, orchestratorError }: OrchestratorSlice): string | null {
  switch (orchestratorStatus) {
    case 'awaiting_approval':
      return orchestratorError === BUILD_LEFT_MESSAGE ? BUILD_LEFT_MESSAGE : 'The plan for your game is ready.';
    case 'decomposing':
    case 'planning':
      return 'Your game is still being planned.';
    case 'failed':
      return `${PLANNING_FAILED_AWAY} ${orchestratorError ?? ''}`.trim();
    default:
      return null;
  }
}

/** The browser asks before it closes or reloads the tab while a game is being built. */
function useLeaveWarning(): void {
  const isBuilding = useEditorStore((s) => s.orchestratorStatus === 'executing');
  useEffect(() => {
    if (!isBuilding) return undefined;
    const ask = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [isBuilding]);
}

/**
 * Tell a person who comes back to a project what became of its game plan (#10663), until they look
 * at it. A project that was just started from a description shows its plan by itself (`useProjectStart`).
 *
 * @param showPlan Opens the dialog that shows the plan. Must be stable.
 * @param isShown Whether that dialog is open.
 */
export function useWaitingPlan(showPlan: () => void, isShown: boolean): void {
  useLeaveWarning();
  const projectId = useEditorStore((s) => s.projectId);
  const planReturned = useEditorStore((s) => s.planReturned);
  const text = useEditorStore(describeReturnedPlan);
  useEffect(() => {
    if (!projectId || !planReturned) return undefined;
    // Seen, built or dropped.
    if (isShown || !text) {
      useEditorStore.getState().forgetPlanReturned();
      return undefined;
    }
    if (readProjectStart(projectId)) return undefined;
    const id = toast.info(text, { duration: Infinity, action: { label: 'Show it', onClick: showPlan } });
    return () => { toast.dismiss(id); };
  }, [projectId, planReturned, text, isShown, showPlan]);
}
