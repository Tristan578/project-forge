import { useCallback, useEffect, useState } from 'react';
import type { QuickStartIdea } from '@/components/onboarding/QuickStartDialog';
import { AnalyticsEvent, trackEvent } from '@/lib/analytics/posthog';
import { offerCustomizeWithAi } from '@/lib/chat/customizeWithAi';
import { clearProjectStart, countProjectStartTry, readProjectStart, type StoredStart } from '@/lib/onboarding/projectStart';
import { requestProjectSave } from '@/lib/projects/requestSave';
import { SCENE_LOADED_EVENT } from '@/lib/scenes/checkpointRecovery';
import { useEditorStore } from '@/stores/editorStore';
import { useOnboardingAttemptStore } from '@/stores/onboardingAttemptStore';
import { useOnboardingStore } from '@/stores/onboardingStore';
import { isOrchestratorRunLive } from '@/stores/slices/orchestratorSlice';
import type { TemplateLoadResult } from '@/stores/slices/sceneSlice';
import { useUserStore } from '@/stores/userStore';

const RELOADED = 'The page was reloaded before your game was built. Your description is still here.';

export interface ProjectStartState {
  /** Something from the dashboard is waiting or on screen: no welcome dialog may cover it. */
  holdsWelcome: boolean;
  /** The description that the quick-start dialog opens with. */
  idea: QuickStartIdea | null;
  /** Call it when that dialog closes. */
  forgetIdea: () => void;
  /** The chosen template is waiting for the engine, or loading. */
  isOpeningTemplate: boolean;
  /** Why it could not be opened. */
  templateFailure: string | null;
  /** The person has chosen another template, or none. */
  dismissTemplateFailure: () => void;
}

/**
 * How often a template is begun with. More than once, so that a reload while it loads does not end
 * in an empty project. Not without end, in case it is the template that makes the tab crash.
 */
const TEMPLATE_TRIES = 2;

/**
 * Carries out what the person chose on the dashboard for this project (#10149, #10150).
 *
 * @param openQuickStart Opens the "Make me a game" dialog. Must be stable.
 */
export function useProjectStart(openQuickStart: () => void): ProjectStartState {
  const projectId = useEditorStore((s) => s.projectId);
  const read = () => (projectId ? readProjectStart(projectId) : null);
  // Read while rendering, so that the welcome dialog is not there for a moment first.
  const [waiting, setWaiting] = useState<StoredStart | null>(read);
  const [idea, setIdea] = useState<QuickStartIdea | null>(null);
  const [templateFailure, setTemplateFailure] = useState<string | null>(null);
  const [prevProjectId, setPrevProjectId] = useState(projectId);
  if (prevProjectId !== projectId) {
    setPrevProjectId(projectId);
    setWaiting(read());
    setIdea(null);
    setTemplateFailure(null);
  }

  // Whether the account can use AI is not known before.
  const profileLoaded = useUserStore((s) => s.profileLoaded);

  useEffect(() => {
    if (!projectId || waiting?.start.kind !== 'description' || !profileLoaded) return undefined;
    const { start: { text, projectType }, tries } = waiting;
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
      setIdea({ text, projectType, agreed, ...(tries > 0 ? { note: RELOADED } : {}) });
      setWaiting(null);
      openQuickStart();
    };
    void begin();
    return () => { cancelled = true; };
  }, [projectId, waiting, profileLoaded, openQuickStart]);

  useEffect(() => {
    if (!projectId || waiting?.start.kind !== 'template') return undefined;
    const { start: { templateId }, tries } = waiting;
    let cancelled = false;
    const begin = async () => {
      await Promise.resolve();
      if (cancelled) return;
      if (tries >= TEMPLATE_TRIES) {
        clearProjectStart(projectId);
        setTemplateFailure('Your template could not be opened. Choose it again, or another one.');
        setWaiting(null);
        return;
      }
      countProjectStartTry(projectId);
      let result: TemplateLoadResult;
      try {
        result = await useEditorStore.getState().loadTemplate(templateId);
      } catch (error) {
        console.error('The template could not be loaded:', error);
        result = { success: false, error: 'Your template could not be opened. Please try again.' };
      }
      if (cancelled) return;
      clearProjectStart(projectId);
      if (result.success) {
        useOnboardingStore.getState().selectPath('template');
        useOnboardingStore.getState().completeOnboarding();
        trackEvent(AnalyticsEvent.TEMPLATE_USED, { templateId });
        trackEvent(AnalyticsEvent.TEMPLATE_APPLIED, { templateId, source: 'dashboard' });
        // Until then the project in the cloud is empty.
        requestProjectSave();
        const { getTemplateInfo } = await import('@/data/templates');
        offerCustomizeWithAi(getTemplateInfo(templateId)?.name ?? templateId);
      } else {
        setTemplateFailure(result.error);
      }
      setWaiting(null);
    };
    // The project's own empty scene goes first, or it would replace the template. The editor page
    // has sent it already when the engine still runs from the project before. Otherwise it is sent
    // when the engine has started.
    if (useEditorStore.getState().isEngineAttached()) {
      void begin();
      return () => { cancelled = true; };
    }
    const onSceneLoaded = () => { void begin(); };
    window.addEventListener(SCENE_LOADED_EVENT, onSceneLoaded, { once: true });
    return () => {
      cancelled = true;
      window.removeEventListener(SCENE_LOADED_EVENT, onSceneLoaded);
    };
  }, [projectId, waiting]);

  // As with every other way out of the welcome dialog: the person knows by now that there are templates.
  const dismissTemplateFailure = useCallback(() => {
    useOnboardingStore.getState().completeOnboarding();
    setTemplateFailure(null);
  }, []);

  // Once it is being built, a reload must not offer it again.
  const isBuilding = useEditorStore((s) => s.orchestratorStatus === 'executing');
  useEffect(() => {
    if (projectId && idea !== null && isBuilding) clearProjectStart(projectId);
  }, [projectId, idea, isBuilding]);

  const forgetIdea = useCallback(() => {
    if (projectId && idea !== null) clearProjectStart(projectId);
    setIdea(null);
  }, [projectId, idea]);

  return {
    holdsWelcome: waiting !== null || idea !== null || templateFailure !== null,
    idea,
    forgetIdea,
    isOpeningTemplate: waiting?.start.kind === 'template',
    templateFailure,
    dismissTemplateFailure,
  };
}
