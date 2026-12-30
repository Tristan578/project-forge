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
import { validateBrief, type BriefIssue, type GameBrief } from './briefSchema';
import {
  addItem, closeDecision, emptyBrief, moveItem, removeItem, setConstraint, staleEdit, updateItem, withItemIds,
  type BriefEditIssue, type BriefFields, type BriefList, type BriefOpResult,
} from './briefOps';

/** `ok` says that the change was made. The issues are then those of the changed brief. */
export interface BriefEditResult {
  ok: boolean;
  issues: BriefEditIssue[];
}

export interface BriefSlice {
  brief: GameBrief | null;
  /** The problems of the brief as it is now. */
  issues: BriefIssue[];
  past: Array<GameBrief | null>;
  future: Array<GameBrief | null>;
  /**
   * A stored brief that this version cannot read, as it was stored. It is saved again as it is,
   * and nothing else can be made until the author lets it go (`discardUnreadable`).
   */
  unreadable: unknown;
  /** The brief as it was opened or saved the last time. */
  savedBrief: GameBrief | null;

  /** Starts a brief: an empty one, or one from a design. */
  createBrief: (design?: unknown) => BriefEditResult;
  replaceBrief: (next: unknown) => BriefEditResult;
  /** Why no other brief can take the place of this one, or `null`. To ask before a design is paid for. */
  whyNotReplace: () => string | null;
  deleteBrief: () => void;
  setFields: (fields: BriefFields) => BriefEditResult;
  setFeel: (feel: Partial<GameBrief['feelDirective']>) => BriefEditResult;
  addItem: (list: BriefList, item: object) => BriefEditResult;
  updateItem: (list: BriefList, id: string, patch: object) => BriefEditResult;
  removeItem: (list: BriefList, id: string) => BriefEditResult;
  moveItem: (list: BriefList, id: string, toIndex: number) => BriefEditResult;
  setConstraint: (index: number, expected: string | undefined, next: string | undefined) => BriefEditResult;
  resolveDecision: (id: string, option: string) => BriefEditResult;
  dismissDecision: (id: string) => BriefEditResult;

  /** Another project was opened, with this stored brief or `undefined`. Untrusted. Ends the history. */
  hydrate: (stored: unknown) => void;
  discardUnreadable: () => void;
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
function showing(brief: GameBrief | null): Pick<BriefSlice, 'brief' | 'issues'> {
  return { brief, issues: brief ? validateBrief(brief).issues : [] };
}

export const createBriefSlice: StateCreator<BriefSlice, [], [], BriefSlice> = (set, get) => {
  const record = (next: GameBrief | null) =>
    set((s) => ({ ...showing(next), past: [...s.past, s.brief].slice(-HISTORY_LIMIT), future: [] }));

  const commit = (draft: unknown): BriefEditResult => {
    const reason = get().whyNotReplace();
    if (reason !== null) return { ok: false, issues: [staleEdit([], reason).issue] };
    const { brief, issues } = validateBrief(draft);
    if (!brief) return { ok: false, issues };
    const next = withItemIds(brief);
    // A field that was left without a change is not a step of undo.
    if (JSON.stringify(next) !== JSON.stringify(get().brief)) record(next);
    return { ok: true, issues };
  };

  const edit = (change: (brief: GameBrief) => BriefOpResult): BriefEditResult => {
    const { brief } = get();
    const result = brief ? change(brief) : staleEdit([], 'there is no brief to change');
    return 'draft' in result ? commit(result.draft) : { ok: false, issues: [result.issue] };
  };

  return {
    ...showing(null),
    past: [],
    future: [],
    unreadable: null,
    savedBrief: null,

    createBrief: (design = emptyBrief()) => commit(design),
    replaceBrief: commit,
    whyNotReplace: () => (get().unreadable === null ? null
      : 'The stored game brief could not be read, and this would replace it. Decide about it in the Game Brief panel first.'),
    deleteBrief: () => {
      if (get().brief) record(null);
    },
    setFields: (fields) => edit((brief) => ({ draft: { ...brief, ...fields } })),
    setFeel: (feel) => edit((brief) => ({ draft: { ...brief, feelDirective: { ...brief.feelDirective, ...feel } } })),
    addItem: (list, item) => edit((brief) => addItem(brief, list, item)),
    updateItem: (list, id, patch) => edit((brief) => updateItem(brief, list, id, patch)),
    removeItem: (list, id) => edit((brief) => removeItem(brief, list, id)),
    moveItem: (list, id, toIndex) => edit((brief) => moveItem(brief, list, id, toIndex)),
    setConstraint: (index, expected, next) => edit((brief) => setConstraint(brief, index, expected, next)),
    resolveDecision: (id, option) => edit((brief) => closeDecision(brief, id, option)),
    dismissDecision: (id) => edit((brief) => closeDecision(brief, id)),

    hydrate: (stored) => {
      const { brief } = validateBrief(stored);
      const opened = brief && withItemIds(brief);
      set({ ...showing(opened), past: [], future: [], unreadable: opened ? null : stored ?? null, savedBrief: opened });
    },
    discardUnreadable: () => set({ unreadable: null }),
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
