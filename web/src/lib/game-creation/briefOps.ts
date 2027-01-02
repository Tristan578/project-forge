/**
 * The changes that can be made to a game brief (idea.FR-1.OP-01, #10175), as
 * pure functions. `briefStore.ts` applies them; the manual editor (#10177) and
 * the assistant (#10182) both go through it, so a change means the same in
 * both.
 *
 * Nothing here checks the values it is given. The store runs `validateBrief`
 * on every result, and takes `unknown` input for that reason. What a function
 * here can refuse is a target that is gone or has changed since the caller
 * looked at it.
 */
import type { BriefIssue, BriefIssueCode, BriefIssuePath, GameBrief } from './briefSchema';

/** `STALE_EDIT` is about a change, never about a brief, so `validateBrief` does not report it. */
export interface BriefEditIssue extends Omit<BriefIssue, 'code'> {
  code: BriefIssueCode | 'STALE_EDIT';
}

export type BriefOpResult = { draft: unknown } | { issue: BriefEditIssue };

/** A list of items with ids. Entities are named by the scene that they are in. */
export type BriefList = 'systems' | 'scenes' | 'assetManifest' | { sceneId: string };

export type BriefFields = Partial<
  Pick<GameBrief, 'title' | 'description' | 'styleDirective' | 'projectType' | 'completionMode'>
>;

interface Item {
  id?: string | undefined;
}

export function staleEdit(path: BriefIssuePath, message: string): { issue: BriefEditIssue } {
  return { issue: { path, message, code: 'STALE_EDIT', severity: 'error' } };
}

/** The smallest brief that the schema accepts: one system and one scene, with no goal and no genre. */
export function emptyBrief(): unknown {
  return {
    id: crypto.randomUUID(),
    title: 'Untitled game',
    description: '',
    projectType: '3d',
    systems: [{ category: 'world', type: 'open', config: {}, priority: 'core' }],
    scenes: [{ name: 'Main', purpose: '', systems: [], entities: [], transitions: [] }],
    assetManifest: [],
    estimatedScope: 'small',
    styleDirective: '',
    feelDirective: { mood: 'neutral', pacing: 'medium', weight: 'medium', oneLiner: 'A new game' },
    constraints: [],
  };
}

/** Gives an id to every item that has none. An id that is there stays. */
export function withItemIds(brief: GameBrief): GameBrief {
  const named = <T extends Item>(item: T): T => (item.id ? item : { ...item, id: crypto.randomUUID() });
  return {
    ...brief,
    systems: brief.systems.map(named),
    scenes: brief.scenes.map((scene) => ({ ...named(scene), entities: scene.entities.map(named) })),
    assetManifest: brief.assetManifest.map(named),
  };
}

/** Remap positional decisions whenever a list's indices change. A removed or
 * previously absent target becomes a permanently invalid array index (-1),
 * rather than acquiring a different item when the list grows. The decision
 * remains visible and dismissible; undo restores its original path. */
function remapDecisionPaths(
  decisions: GameBrief['openDecisions'], prefix: string[], position: (oldIndex: number) => number,
): GameBrief['openDecisions'] {
  return decisions?.map((decision) => {
    const path = decision.path.split('.');
    const index = path[prefix.length];
    if (!prefix.every((key, offset) => key === path[offset]) || index === undefined || !/^(0|[1-9]\d*)$/.test(index)) {
      return decision;
    }
    const next = position(Number(index));
    if (String(next) === index) return decision;
    path[prefix.length] = String(next);
    return { ...decision, path: path.join('.') };
  });
}

function validList(list: BriefList): boolean {
  if (typeof list === 'string') return ['systems', 'scenes', 'assetManifest'].includes(list);
  return !!list && typeof list === 'object' && !Array.isArray(list) &&
    Object.keys(list).length === 1 && Object.hasOwn(list, 'sceneId') && typeof list.sceneId === 'string';
}

function stableList(path: readonly string[]): boolean {
  return path.length === 1 && ['systems', 'scenes', 'assetManifest'].includes(path[0]!) ||
    path.length === 3 && path[0] === 'scenes' && /^\d+$/.test(path[1]!) && path[2] === 'entities';
}

function read(node: unknown, key: string): unknown {
  return node !== null && typeof node === 'object' && Object.hasOwn(node, key)
    ? (node as Record<string, unknown>)[key] : undefined;
}

/** A patch may replace entire nested lists. Only structural item IDs can
 * prove continuity; idless lists that changed cannot promise positional identity. */
export function preservePatchedDecisionTargets(brief: GameBrief, draft: GameBrief): GameBrief {
  const decisions = brief.openDecisions?.map(decision => {
    const path = decision.path.split('.');
    const nextPath = [...path];
    let before: unknown = brief;
    let after: unknown = draft;
    const stale = (i: number) => {
      nextPath[i] = '-1';
      return { ...decision, path: nextPath.join('.') };
    };
    for (let i = 0; i < path.length; i++) {
      const key = path[i]!;
      if (key === '-1') return decision;
      if (Array.isArray(before) || Array.isArray(after)) {
        if (!Array.isArray(before) || !Array.isArray(after) || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= before.length) return stale(i);
        const oldIndex = Number(key);
        if (stableList(path.slice(0, i))) {
          const id = read(before[oldIndex], 'id');
          if (typeof id !== 'string' || before.filter(item => read(item, 'id') === id).length !== 1 ||
              after.filter(item => read(item, 'id') === id).length !== 1) return stale(i);
          nextPath[i] = String(after.findIndex(item => read(item, 'id') === id));
        } else if (JSON.stringify(before) !== JSON.stringify(after)) {
          return stale(i);
        }
      } else if (i < path.length - 1 && (before === null || typeof before !== 'object' || after === null || typeof after !== 'object')) {
        return stale(i);
      }
      before = read(before, key);
      after = read(after, nextPath[i]!);
    }
    const next = nextPath.join('.');
    return next === decision.path ? decision : { ...decision, path: next };
  });
  return decisions === undefined ? draft : { ...draft, openDecisions: decisions };
}

function uniqueItemId(brief: GameBrief, id: unknown): boolean {
  if (typeof id !== 'string') return false;
  return [...brief.systems, ...brief.scenes, ...brief.scenes.flatMap(scene => scene.entities),
    ...brief.assetManifest, ...(brief.openDecisions ?? [])].filter(item => item.id === id).length === 1;
}

function resolvableTarget(brief: GameBrief, path: string[]): boolean {
  let node: unknown = brief;
  for (let i = 0; i < path.length; i++) {
    const key = path[i]!;
    if (key === '-1' || node === null || typeof node !== 'object') return false;
    if (Array.isArray(node)) {
      if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= node.length) return false;
      if (stableList(path.slice(0, i)) && !uniqueItemId(brief, read(node[Number(key)], 'id'))) return false;
    }
    node = read(node, key);
  }
  return true;
}

/** Changes the items of one list, unless the list or the item `id` is gone. */
function editList(
  brief: GameBrief,
  list: BriefList,
  id: string | null,
  change: (items: readonly Item[]) => unknown[],
  indicesChange = false,
): BriefOpResult {
  if (!validList(list)) return staleEdit([], 'this list is not editable');
  const scenes = typeof list === 'string' ? [] : brief.scenes.filter((s) => s.id === list.sceneId);
  const scene = scenes.length === 1 ? scenes[0] : undefined;
  const items: Item[] | undefined = typeof list === 'string' ? brief[list] : scene?.entities;
  if (!items || (id !== null && items.filter((item) => item.id === id).length !== 1)) {
    return staleEdit([typeof list === 'string' ? list : 'scenes'], 'this part is no longer in the brief');
  }
  const changed = change(items);
  const prefix = typeof list === 'string' ? [list] : ['scenes', String(brief.scenes.findIndex((s) => s === scene)), 'entities'];
  const decisions = indicesChange
    ? remapDecisionPaths(brief.openDecisions, prefix, (index) => index < items.length ? changed.indexOf(items[index]) : -1)
    : brief.openDecisions;
  const root = decisions === undefined ? brief : { ...brief, openDecisions: decisions };
  if (typeof list === 'string') return { draft: { ...root, [list]: changed } };
  return { draft: { ...root, scenes: brief.scenes.map((s) => (s === scene ? { ...s, entities: changed } : s)) } };
}

export function addItem(brief: GameBrief, list: BriefList, item: object): BriefOpResult {
  return editList(brief, list, null, (items) => [...items, item], true);
}

export function updateItem(brief: GameBrief, list: BriefList, id: string, patch: object): BriefOpResult {
  const result = editList(brief, list, id, (items) => items.map((item) => (item.id === id ? { ...item, ...patch, id } : item)));
  // Whole-item patches can replace nested idless lists. A scene's replacement
  // entity list explicitly adds/removes identities; retained IDs still remap.
  return 'draft' in result ? { draft: preservePatchedDecisionTargets(brief, result.draft as GameBrief) } : result;
}

export function removeItem(brief: GameBrief, list: BriefList, id: string): BriefOpResult {
  return editList(brief, list, id, (items) => items.filter((item) => item.id !== id), true);
}

export function moveItem(brief: GameBrief, list: BriefList, id: string, toIndex: number): BriefOpResult {
  return editList(brief, list, id, (items) => {
    const rest = items.filter((item) => item.id !== id);
    rest.splice(Math.max(0, toIndex), 0, ...items.filter((item) => item.id === id));
    return rest;
  }, true);
}

/**
 * Changes one constraint. Constraints are plain text without an id, so the
 * caller says which text it expects at `index`: `undefined` one past the end
 * adds a constraint, and `next: undefined` removes one.
 */
export function setConstraint(
  brief: GameBrief,
  index: number,
  expected: string | undefined,
  next: string | undefined,
): BriefOpResult {
  const { constraints } = brief;
  if (!Number.isSafeInteger(index) || index < 0 || index > constraints.length || constraints[index] !== expected) {
    return staleEdit(['constraints', index], 'this constraint has changed since it was read');
  }
  const kept = next === undefined ? [] : [next];
  const decisions = remapDecisionPaths(brief.openDecisions, ['constraints'], (oldIndex) => {
    if (oldIndex >= constraints.length || (oldIndex === index && next === undefined)) return -1;
    return next === undefined && oldIndex > index ? oldIndex - 1 : oldIndex;
  });
  const root = decisions === undefined ? brief : { ...brief, openDecisions: decisions };
  return { draft: { ...root, constraints: [...constraints.slice(0, index), ...kept, ...constraints.slice(index + 1)] } };
}

function setAt(node: unknown, [key, ...rest]: string[], value: string): unknown {
  if (key === undefined) return value;
  if (Array.isArray(node)) return node.map((item, i) => (String(i) === key ? setAt(item, rest, value) : item));
  return { ...(node as object), [key]: setAt((node as Record<string, unknown> | undefined)?.[key], rest, value) };
}

/**
 * Closes an open decision. With an `option`, that option is written to the
 * place that the decision is about; without one, the brief stays as it is.
 */
export function closeDecision(brief: GameBrief, id: string, option?: string): BriefOpResult {
  const matches = brief.openDecisions?.filter((d) => d.id === id) ?? [];
  const decision = matches.length === 1 ? matches[0] : undefined;
  if (!decision || (option !== undefined && !decision.options.includes(option))) {
    return staleEdit(['openDecisions'], 'this decision or option is no longer in the brief');
  }
  const rest = { ...brief, openDecisions: brief.openDecisions?.filter((d) => d !== decision) };
  if (option === undefined) return { draft: rest };
  if (!uniqueItemId(brief, id)) return staleEdit(['openDecisions'], 'this decision identity is ambiguous');
  const path = decision.path.split('.');
  const identityPath = /^(?:id|(?:systems|scenes|assetManifest)\.\d+\.id|scenes\.\d+\.entities\.\d+\.id)$/.test(decision.path);
  if (identityPath || path[0] === 'briefVersion' || path[0] === 'openDecisions' || path.some((key) => ['__proto__', 'constructor', 'prototype'].includes(key))) {
    return staleEdit(path, 'this decision cannot change the identity or structure of the brief');
  }
  if (!resolvableTarget(brief, path)) return staleEdit(path, 'the part of the brief that this decision is about is gone or ambiguous');
  const draft = setAt(rest, path, option);
  const written = path.reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], draft);
  return written === option ? { draft } : staleEdit(path, 'the part of the brief that this decision is about is gone');
}
