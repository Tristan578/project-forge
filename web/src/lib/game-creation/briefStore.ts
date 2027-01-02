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
  addItem, closeDecision, emptyBrief, moveItem, preservePatchedDecisionTargets, removeItem, setConstraint, staleEdit, updateItem, withItemIds,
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

  /** Starts a brief: an empty one, or one from a design. */
  createBrief: (design?: unknown) => BriefEditResult;
  replaceBrief: (next: unknown) => BriefEditResult;
  deleteBrief: () => BriefEditResult;
  setFields: (fields: BriefFields) => BriefEditResult;
  setFeel: (feel: Partial<GameBrief['feelDirective']>) => BriefEditResult;
  addItem: (list: BriefList, item: object) => BriefEditResult;
  updateItem: (list: BriefList, id: string, patch: object) => BriefEditResult;
  removeItem: (list: BriefList, id: string) => BriefEditResult;
  moveItem: (list: BriefList, id: string, toIndex: number) => BriefEditResult;
  setConstraint: (index: number, expected: string | undefined, next: string | undefined) => BriefEditResult;
  resolveDecision: (id: string, option: string) => BriefEditResult;
  dismissDecision: (id: string) => BriefEditResult;

  undo: () => BriefEditResult;
  redo: () => BriefEditResult;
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

  const commit = (draft: unknown, remapFrom?: GameBrief): BriefEditResult => {
    const parsed = validateBrief(draft);
    if (!parsed.brief) return { ok: false, issues: parsed.issues };
    // Only a validated JSON-compatible patch may be compared/remapped.
    // Revalidate changed decision paths so the returned issues describe them.
    const { brief, issues } = remapFrom
      ? validateBrief(preservePatchedDecisionTargets(remapFrom, parsed.brief))
      : parsed;
    if (!brief) return { ok: false, issues };
    const next = withItemIds(brief);
    // A field that was left without a change is not a step of undo.
    if (JSON.stringify(next) !== JSON.stringify(get().brief)) record(next);
    return { ok: true, issues };
  };

  const edit = (change: (brief: GameBrief) => BriefOpResult, remapPatchedTargets = false): BriefEditResult => {
    const { brief } = get();
    const result = brief ? change(brief) : staleEdit([], 'there is no brief to change');
    return 'draft' in result ? commit(result.draft, remapPatchedTargets ? brief ?? undefined : undefined) : { ok: false, issues: [result.issue] };
  };

  const restore = (direction: 'undo' | 'redo'): BriefEditResult => {
    const state = get();
    const candidate = direction === 'undo' ? state.past.at(-1) : state.future[0];
    if (candidate === undefined) return { ok: true, issues: state.issues };
    const validated = candidate === null ? { brief: null, issues: [] } : validateBrief(candidate);
    if (candidate !== null && !validated.brief) return { ok: false, issues: validated.issues };
    const next = validated.brief ? withItemIds(validated.brief) : null;
    set(direction === 'undo'
      ? { ...showing(next), past: state.past.slice(0, -1), future: [state.brief, ...state.future] }
      : { ...showing(next), past: [...state.past, state.brief], future: state.future.slice(1) });
    return { ok: true, issues: get().issues };
  };

  return {
    ...showing(null),
    past: [],
    future: [],

    createBrief: (design = emptyBrief()) => commit(design),
    replaceBrief: commit,
    deleteBrief: () => {
      if (get().brief) record(null);
      return { ok: true, issues: [] };
    },
    setFields: (fields) => edit((brief) => {
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return staleEdit([], 'expected brief fields');
      const extra = Object.keys(fields).find(key => !['title', 'description', 'styleDirective', 'projectType', 'completionMode'].includes(key));
      return extra === undefined ? { draft: { ...brief, ...fields } } : staleEdit([extra], 'this field is not editable here');
    }),
    setFeel: (feel) => edit((brief) => ({ draft: { ...brief, feelDirective: { ...brief.feelDirective, ...feel } } }), true),
    addItem: (list, item) => edit((brief) => addItem(brief, list, item)),
    updateItem: (list, id, patch) => edit((brief) => updateItem(brief, list, id, patch), true),
    removeItem: (list, id) => edit((brief) => removeItem(brief, list, id)),
    moveItem: (list, id, toIndex) => edit((brief) => moveItem(brief, list, id, toIndex)),
    setConstraint: (index, expected, next) => edit((brief) => setConstraint(brief, index, expected, next)),
    resolveDecision: (id, option) => edit((brief) => typeof option === 'string' ? closeDecision(brief, id, option) : staleEdit(['openDecisions'], 'an option is required')),
    dismissDecision: (id) => edit((brief) => closeDecision(brief, id)),

    undo: () => restore('undo'),
    redo: () => restore('redo'),
    canUndo: () => get().past.length > 0,
    canRedo: () => get().future.length > 0,
  };
};

export const useBriefStore = create<BriefSlice>()(createBriefSlice);
