/**
 * The brief of the open project, and every change to it (#10175). One store
 * for the manual editor and the assistant.
 *
 * Each change is one step of undo. A change that the schema refuses leaves the
 * brief and the history as they were; a change that is valid in shape but
 * breaks a rule between fields (`validateBrief`) is kept, with the problem in
 * `issues`, so that a person can put it right in the next step.
 */
import { create, type StateCreator } from 'zustand';
import { briefIssues, knownTier } from './briefBudgets';
import { validateBrief, type GameBrief } from './briefSchema';
import {
  addItem, brokenLock, closeDecision, emptyBrief, moveItem, removeItem, setConstraint, setLocked, staleEdit, updateItem,
  whyLocked, withItemIds,
  type BriefEditIssue, type BriefFields, type BriefList, type BriefOpResult,
} from './briefOps';
import type { UserTier } from './types';

/** `ok` says that the change was made. The issues are then those of the changed brief. */
export interface BriefEditResult {
  ok: boolean;
  issues: BriefEditIssue[];
}

/** Every change to the brief. The author's are in the store itself, the assistant's in its `ai`. */
interface BriefChanges {
  /** Starts a brief: an empty one, or one from a design. */
  createBrief: (design?: unknown) => BriefEditResult;
  replaceBrief: (next: unknown) => BriefEditResult;
  /** Why no other brief can take the place of this one, or `null`. To ask before a design is paid for. */
  whyNotReplace: () => string | null;
  deleteBrief: () => BriefEditResult;
  setFields: (fields: BriefFields) => BriefEditResult;
  setFeel: (feel: Partial<GameBrief['feelDirective']>) => BriefEditResult;
  addItem: (list: BriefList, item: object) => BriefEditResult;
  updateItem: (list: BriefList, id: string, patch: object) => BriefEditResult;
  removeItem: (list: BriefList, id: string) => BriefEditResult;
  moveItem: (list: BriefList, id: string, toIndex: number) => BriefEditResult;
  setConstraint: (index: number, expected: string | undefined, next: string | undefined) => BriefEditResult;
  /** Changes the given limits. `undefined` takes one away. */
  setBudgets: (budgets: NonNullable<GameBrief['budgets']>) => BriefEditResult;
  resolveDecision: (id: string, option: string) => BriefEditResult;
  dismissDecision: (id: string) => BriefEditResult;
}

export interface BriefSlice extends BriefChanges {
  brief: GameBrief | null;
  /** The problems of the brief as it is now, its limits included. */
  issues: BriefEditIssue[];
  /** The plan of the account that the issues are for. */
  issuesFor: UserTier | null;
  past: Array<GameBrief | null>;
  future: Array<GameBrief | null>;
  /**
   * A stored brief that this version cannot read, as it was stored. It is saved again as it is,
   * and nothing else can be made until the author lets it go (`discardUnreadable`).
   */
  unreadable: unknown;
  /** The brief as it was opened or saved the last time. */
  savedBrief: GameBrief | null;

  /** The same changes for the assistant. One that would touch a locked part is refused (#10183). */
  ai: BriefChanges;
  /** Locks a system, scene, entity or asset against the assistant, or unlocks it. */
  setLocked: (id: string, isLocked: boolean) => BriefEditResult;

  /** Another project was opened, with this stored brief or `undefined`. Untrusted. Ends the history. */
  hydrate: (stored: unknown) => void;
  discardUnreadable: () => void;
  /** Looks at the issues again when the plan of the account is another one by now. */
  recheck: () => void;
  /** What to store: the brief, or the one that could not be read. `null` when there is none. */
  serialize: () => unknown;
  editedSinceLoad: () => boolean;
  markSaved: () => void;

  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
}

const HISTORY_LIMIT = 100;

/** A brief with its problems. Kept in the state, so that a panel can select them without making a new list. */
function showing(brief: GameBrief | null): Pick<BriefSlice, 'brief' | 'issues' | 'issuesFor'> {
  return { brief, issues: brief ? briefIssues(brief) : [], issuesFor: brief && knownTier() };
}

export const createBriefSlice: StateCreator<BriefSlice, [], [], BriefSlice> = (set, get) => {
  const record = (next: GameBrief | null) =>
    set((s) => ({ ...showing(next), past: [...s.past, s.brief].slice(-HISTORY_LIMIT), future: [] }));

  const changesBy = (actor: 'manual' | 'ai') => {
    const refusal = (next: GameBrief | null) => (actor === 'ai' ? brokenLock(get().brief, next) : null);

    const whyUnreadable = () => (get().unreadable === null ? null
      : 'The stored game brief could not be read, and this would replace it. Decide about it in the Game Brief panel first.');
    const whyNotReplace = () => whyUnreadable() ?? (actor === 'ai' ? whyLocked(get().brief) : null);

    const commit = (draft: unknown): BriefEditResult => {
      const reason = whyUnreadable();
      if (reason !== null) return { ok: false, issues: [staleEdit([], reason).issue] };
      const { brief, issues } = validateBrief(draft);
      if (!brief) return { ok: false, issues };
      const next = withItemIds(brief);
      const locked = refusal(next);
      if (locked) return { ok: false, issues: [locked] };
      // A field that was left without a change is not a step of undo.
      if (JSON.stringify(next) !== JSON.stringify(get().brief)) record(next);
      return { ok: true, issues: get().issues };
    };

    const edit = (change: (brief: GameBrief) => BriefOpResult): BriefEditResult => {
      const { brief } = get();
      const result = brief ? change(brief) : staleEdit([], 'there is no brief to change');
      return 'draft' in result ? commit(result.draft) : { ok: false, issues: [result.issue] };
    };

    return {
      createBrief: (design = emptyBrief()) => commit(design),
      // The author's limits outlive a design of the assistant, which knows nothing of them.
      replaceBrief: (next) => commit(actor === 'ai' && get().brief?.budgets ? { ...(next as object), budgets: get().brief?.budgets } : next),
      whyNotReplace,
      deleteBrief: () => {
        const locked = refusal(null);
        if (locked) return { ok: false, issues: [locked] };
        if (get().brief) record(null);
        return { ok: true, issues: [] };
      },
      setFields: (fields) => edit((brief) => ({ draft: { ...brief, ...fields } })),
      setFeel: (feel) => edit((brief) => ({ draft: { ...brief, feelDirective: { ...brief.feelDirective, ...feel } } })),
      addItem: (list, item) => edit((brief) => addItem(brief, list, item)),
      updateItem: (list, id, patch) => edit((brief) => updateItem(brief, list, id, patch)),
      removeItem: (list, id) => edit((brief) => removeItem(brief, list, id)),
      moveItem: (list, id, toIndex) => edit((brief) => moveItem(brief, list, id, toIndex)),
      setConstraint: (index, expected, next) => edit((brief) => setConstraint(brief, index, expected, next)),
      setBudgets: (budgets) => edit((brief) => ({ draft: { ...brief, budgets: { ...brief.budgets, ...budgets } } })),
      resolveDecision: (id, option) => edit((brief) => closeDecision(brief, id, option)),
      dismissDecision: (id) => edit((brief) => closeDecision(brief, id)),
      setLocked: (id, isLocked) => edit((brief) => setLocked(brief, id, isLocked)),
    } satisfies BriefChanges & Pick<BriefSlice, 'setLocked'>;
  };
  const { setLocked: _notForTheAssistant, ...ai } = changesBy('ai');

  return {
    ...showing(null),
    past: [],
    future: [],
    unreadable: null,
    savedBrief: null,

    ...changesBy('manual'),
    ai,

    hydrate: (stored) => {
      const { brief } = validateBrief(stored);
      const opened = brief && withItemIds(brief);
      set({ ...showing(opened), past: [], future: [], unreadable: opened ? null : stored ?? null, savedBrief: opened });
    },
    discardUnreadable: () => set({ unreadable: null }),
    recheck: () => {
      if (get().brief && get().issuesFor !== knownTier()) set((s) => showing(s.brief));
    },
    serialize: () => get().brief ?? get().unreadable,
    editedSinceLoad: () => get().brief !== get().savedBrief,
    markSaved: () => set((s) => ({ savedBrief: s.brief })),

    undo: () =>
      set((s) => {
        const previous = s.past.at(-1);
        if (previous === undefined) return s;
        return { ...showing(previous), past: s.past.slice(0, -1), future: [s.brief, ...s.future] };
      }),
    redo: () =>
      set((s) => {
        const [next, ...future] = s.future;
        if (next === undefined) return s;
        return { ...showing(next), past: [...s.past, s.brief], future };
      }),
    canUndo: () => get().past.length > 0,
    canRedo: () => get().future.length > 0,
  };
};

export const useBriefStore = create<BriefSlice>()(createBriefSlice);
