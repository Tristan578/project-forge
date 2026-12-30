/**
 * Writing the brief with the assistant (idea.FR-1.OP-02, #10180). Kept outside the panel, so
 * that a draft that was paid for arrives when the panel was closed meanwhile.
 */
import { create } from 'zustand';
import { useBriefStore } from './briefStore';
import { DesignRequestError, requestDesign } from './requestDesign';

interface BriefDraftState {
  /** The request that is on its way. */
  running: AbortController | null;
  error: string | null;
  /** Ask for a design and make it the brief, as one step of undo. @returns Whether the brief is the new one. */
  write: (idea: string, projectType: '2d' | '3d') => Promise<boolean>;
  /** Give it up. What still arrives is thrown away. */
  cancel: () => void;
}

const NO_ACCESS = 'Writing with AI needs a paid plan or tokens. You can write the whole brief by hand on every plan.';

export const useBriefDraftStore = create<BriefDraftState>()((set, get) => ({
  running: null,
  error: null,
  write: async (idea, projectType) => {
    if (get().running) return false;
    const { whyNotReplace, replaceBrief } = useBriefStore.getState().ai;
    // Before anything is paid for.
    const reason = whyNotReplace();
    if (reason !== null) {
      set({ error: reason });
      return false;
    }
    const controller = new AbortController();
    set({ running: controller, error: null });
    let error: string | null = null;
    try {
      const design = await requestDesign(idea, projectType, controller.signal);
      if (controller.signal.aborted) return false;
      const { ok, issues } = replaceBrief(design);
      if (!ok) error = `The AI's design could not be used: ${issues[0]?.message ?? 'it is not a brief'}. Your brief is unchanged.`;
    } catch (caught) {
      if (controller.signal.aborted) return false;
      if (caught instanceof DesignRequestError) error = caught.code === 'TIER_REQUIRED' ? NO_ACCESS : caught.message;
      else error = 'The AI could not be reached. Check your connection and try again. Your brief is unchanged.';
    }
    set({ running: null, error });
    return error === null;
  },
  cancel: () => {
    get().running?.abort();
    set({ running: null, error: null });
  },
}));
