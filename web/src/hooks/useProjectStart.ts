import { useCallback, useEffect, useState } from 'react';
import type { QuickStartIdea } from '@/components/onboarding/QuickStartDialog';
import { clearProjectStart, countProjectStartTry, readProjectStart, type StoredStart } from '@/lib/onboarding/projectStart';
import { useEditorStore } from '@/stores/editorStore';
import { useOnboardingAttemptStore } from '@/stores/onboardingAttemptStore';
import { useOnboardingStore } from '@/stores/onboardingStore';
import { isOrchestratorRunLive } from '@/stores/slices/orchestratorSlice';
import { useUserStore } from '@/stores/userStore';

const RELOADED = 'The page was reloaded before your game was built. Your description is still here.';

export interface ProjectStartState {
  /** Something from the dashboard is waiting or on screen: no welcome dialog may cover it. */
  holdsWelcome: boolean;
  /** The description that the quick-start dialog opens with. */
  idea: QuickStartIdea | null;
  /** Call it when that dialog closes. */
  forgetIdea: () => void;
}

/**
 * Carries out what the person chose on the dashboard for this project (#10149).
 *
 * @param openQuickStart Opens the "Make me a game" dialog. Must be stable.
 */
export function useProjectStart(openQuickStart: () => void): ProjectStartState {
  const projectId = useEditorStore((s) => s.projectId);
  const read = () => (projectId ? readProjectStart(projectId) : null);
  // Read while rendering, so that the welcome dialog is not there for a moment first.
  const [waiting, setWaiting] = useState<StoredStart | null>(read);
  const [idea, setIdea] = useState<QuickStartIdea | null>(null);
  const [prevProjectId, setPrevProjectId] = useState(projectId);
  if (prevProjectId !== projectId) {
    setPrevProjectId(projectId);
    setWaiting(read());
    setIdea(null);
  }

  // Whether the account can use AI is not known before.
  const profileLoaded = useUserStore((s) => s.profileLoaded);

  useEffect(() => {
    if (!projectId || waiting?.start.kind !== 'description' || !profileLoaded) return undefined;
    const { start: { text }, tries } = waiting;
    let cancelled = false;
    const begin = async () => {
      // React runs an effect twice in development. This one must begin once.
      await Promise.resolve();
      if (cancelled) return;
      // The plan says whether the balance is enough for the build, and reads it from the store.
      if (useUserStore.getState().tokenBalance === null) await useUserStore.getState().fetchBalance();
      if (cancelled) return;
      const { orchestratorStatus, cancelPipeline } = useEditorStore.getState();
      // A plan or build of the project that was open before. It must not go on in this one.
      if (isOrchestratorRunLive(orchestratorStatus)) cancelPipeline();
      const { profileLoaded: loaded, createdAt, canUseAI } = useUserStore.getState();
      const isRefused = loaded && createdAt !== null && !canUseAI();
      const agreed = tries === 0 && !isRefused;
      // Also when the person has to press the button first: a reload after that must not plan again.
      countProjectStartTry(projectId);
      useOnboardingStore.getState().selectPath('ai');
      useOnboardingAttemptStore.getState().startAttempt();
      setIdea({ text, agreed, ...(tries > 0 ? { note: RELOADED } : {}) });
      setWaiting(null);
      openQuickStart();
    };
    void begin();
    return () => { cancelled = true; };
  }, [projectId, waiting, profileLoaded, openQuickStart]);

  // Once it is being built, a reload must not offer it again.
  const isBuilding = useEditorStore((s) => s.orchestratorStatus === 'executing');
  useEffect(() => {
    if (projectId && idea !== null && isBuilding) clearProjectStart(projectId);
  }, [projectId, idea, isBuilding]);

  const forgetIdea = useCallback(() => {
    if (projectId && idea !== null) clearProjectStart(projectId);
    setIdea(null);
  }, [projectId, idea]);

  return { holdsWelcome: waiting !== null || idea !== null, idea, forgetIdea };
}
