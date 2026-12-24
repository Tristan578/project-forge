import { useCallback, useEffect, useState } from 'react';
import type { QuickStartIdea } from '@/components/onboarding/QuickStartDialog';
import { AnalyticsEvent, trackEvent } from '@/lib/analytics/posthog';
import { offerCustomizeWithAi } from '@/lib/chat/customizeWithAi';
import {
  clearProjectStart, countProjectStartTry, readProjectStart, resetProjectStartTries, type StoredStart,
} from '@/lib/onboarding/projectStart';
import { requestProjectSave } from '@/lib/projects/requestSave';
import { loadAutoSaveEntry } from '@/lib/storage/autoSave';
import { SCENE_LOADED_EVENT } from '@/lib/scenes/checkpointRecovery';
import { useEditorStore } from '@/stores/editorStore';
import { useOnboardingAttemptStore } from '@/stores/onboardingAttemptStore';
import { useOnboardingStore } from '@/stores/onboardingStore';
import { PLANNING_FAILED_AWAY } from '@/hooks/useWaitingPlan';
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
  /** Open the project without it. `null` once it is loading, because that cannot be undone. */
  skipTemplate: (() => void) | null;
  /** Why it could not be opened. */
  templateFailure: string | null;
  /** The person has chosen another template, or none. */
  dismissTemplateFailure: () => void;
}

/**
 * Whether this browser holds unsaved work of the project. It is offered to the person, and neither a
 * template nor a new game may take its place. The choice is dropped, because it has been used.
 */
async function hasRecoveryCopy(projectId: string): Promise<boolean> {
  if (await loadAutoSaveEntry(projectId) === null) return false;
  clearProjectStart(projectId);
  return true;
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
  const hasLoadError = useEditorStore((s) => s.sceneLoadError != null);
  const [waiting, setWaiting] = useState<StoredStart | null>(read);
  const [idea, setIdea] = useState<QuickStartIdea | null>(null);
  const [templateFailure, setTemplateFailure] = useState<string | null>(null);
  const [isLoadingTemplate, setIsLoadingTemplate] = useState(false);
  /** A template that is open, and not saved yet as far as is known. */
  const [unsavedStart, setUnsavedStart] = useState<string | null>(null);
  const [prevProjectId, setPrevProjectId] = useState(projectId);
  if (prevProjectId !== projectId) {
    setPrevProjectId(projectId);
    setWaiting(read());
    setIdea(null);
    setTemplateFailure(null);
    setIsLoadingTemplate(false);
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
      const isPlanThere = () => isOrchestratorRunLive(useEditorStore.getState().orchestratorStatus);
      // Planned while the person was away. They are to hear how that ended, whatever else there is.
      const hasFailedAway = useEditorStore.getState().orchestratorStatus === 'failed';
      if (!isPlanThere() && !hasFailedAway && await hasRecoveryCopy(projectId)) {
        if (!cancelled) setWaiting(null);
        return;
      }
      if (cancelled) return;
      useEditorStore.getState().setSavesWhenBuilt(true);
      // The plan says whether the balance is enough for the build, and reads it from the store.
      if (useUserStore.getState().tokenBalance === null) await useUserStore.getState().fetchBalance();
      if (cancelled) return;
      // The person left the project while its game was being planned, and is back.
      if (isPlanThere()) {
        useOnboardingAttemptStore.getState().startAttempt();
        setIdea({ text, agreed: false });
        setWaiting(null);
        openQuickStart();
        return;
      }
      const { profileLoaded: loaded, createdAt, canUseAI } = useUserStore.getState();
      const isRefused = loaded && createdAt !== null && !canUseAI();
      const { orchestratorStatus, orchestratorError } = useEditorStore.getState();
      // Opening a project clears this, unless its planning went on while the person was away.
      const failure = orchestratorStatus === 'failed' ? `${PLANNING_FAILED_AWAY} ${orchestratorError ?? ''}`.trim() : null;
      const agreed = tries === 0 && !isRefused && !failure;
      const note = failure ?? (tries > 0 ? RELOADED : undefined);
      // Also when the person has to press the button first: a reload after that must not plan again.
      countProjectStartTry(projectId);
      useOnboardingStore.getState().selectPath('ai');
      useOnboardingAttemptStore.getState().startAttempt();
      setIdea({ text, agreed, ...(note ? { note } : {}) });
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
      if (await hasRecoveryCopy(projectId)) {
        if (!cancelled) setWaiting(null);
        return;
      }
      if (cancelled) return;
      if (tries >= TEMPLATE_TRIES) {
        clearProjectStart(projectId);
        setTemplateFailure('Your template could not be opened. Choose it again, or another one.');
        setWaiting(null);
        return;
      }
      countProjectStartTry(projectId);
      setIsLoadingTemplate(true);
      let result: TemplateLoadResult;
      try {
        result = await useEditorStore.getState().loadTemplate(templateId);
      } catch (error) {
        console.error('The template could not be loaded:', error);
        result = { success: false, error: 'Your template could not be opened. Please try again.' };
      }
      if (cancelled) return;
      setIsLoadingTemplate(false);
      if (result.success) {
        // Kept until the project is saved: if this tab is closed before, opening it again finds the template.
        resetProjectStartTries(projectId);
        setUnsavedStart(projectId);
        useOnboardingStore.getState().selectPath('template');
        useOnboardingStore.getState().completeOnboarding();
        trackEvent(AnalyticsEvent.TEMPLATE_USED, { templateId });
        trackEvent(AnalyticsEvent.TEMPLATE_APPLIED, { templateId, source: 'dashboard' });
        requestProjectSave();
        const { getTemplateInfo } = await import('@/data/templates');
        offerCustomizeWithAi(getTemplateInfo(templateId)?.name ?? templateId);
      } else {
        clearProjectStart(projectId);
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

  const isSaved = useEditorStore((s) => s.cloudSaveStatus === 'saved');
  useEffect(() => {
    if (unsavedStart && unsavedStart === projectId && isSaved) clearProjectStart(unsavedStart);
  }, [unsavedStart, projectId, isSaved]);

  const skipTemplate = useCallback(() => {
    if (projectId) clearProjectStart(projectId);
    setWaiting(null);
  }, [projectId]);

  // As with every other way out of the welcome dialog: the person knows by now that there are templates.
  const dismissTemplateFailure = useCallback(() => {
    useOnboardingStore.getState().completeOnboarding();
    setTemplateFailure(null);
  }, []);

  // Once it is being built, a reload must not offer it again.
  const isBuilding = useEditorStore((s) => s.orchestratorStatus === 'executing');
  useEffect(() => {
    if (!projectId || idea === null || !isBuilding) return;
    clearProjectStart(projectId);
    // Again, because stopping a build ends it, and the person can try again in the same dialog.
    useEditorStore.getState().setSavesWhenBuilt(true);
  }, [projectId, idea, isBuilding]);

  // The first build of a described project is the project. It has cost tokens, and until it is
  // saved the project in the cloud is empty. The person can close the dialog while it runs.
  // It can also leave the project and build the plan after coming back, so the plan carries this.
  const isBuiltToSave = useEditorStore((s) => s.orchestratorStatus === 'completed' && s.savesWhenBuilt);
  useEffect(() => {
    if (!isBuiltToSave || !projectId) return;
    useEditorStore.getState().setSavesWhenBuilt(false);
    requestProjectSave();
    void useUserStore.getState().fetchBalance();
  }, [isBuiltToSave, projectId]);

  const forgetIdea = useCallback(() => {
    if (projectId && idea !== null) clearProjectStart(projectId);
    setIdea(null);
  }, [projectId, idea]);

  return {
    holdsWelcome: waiting !== null || idea !== null || templateFailure !== null,
    idea,
    forgetIdea,
    // When the project's own scene was refused, a notice about that is on screen, and says to reload.
    isOpeningTemplate: waiting?.start.kind === 'template' && !hasLoadError,
    skipTemplate: isLoadingTemplate ? null : skipTemplate,
    templateFailure,
    dismissTemplateFailure,
  };
}
