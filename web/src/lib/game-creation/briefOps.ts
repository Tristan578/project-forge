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
  Pick<GameBrief, 'title' | 'description' | 'styleDirective' | 'projectType' | 'completionMode' | 'feelDirective'>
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

/** What the author knows a part by, for a question about it. */
export function briefPartName(brief: GameBrief | null, id: string): string | undefined {
  const is = (item: Item) => item.id === id;
  return brief?.systems.find(is)?.type
    ?? [...brief?.scenes ?? [], ...brief?.scenes.flatMap(({ entities }) => entities) ?? []].find(is)?.name
    ?? brief?.assetManifest.find(is)?.description;
}

/** Changes the items of one list, unless the list or the item `id` is gone. */
function editList(
  brief: GameBrief,
  list: BriefList,
  id: string | null,
  change: (items: readonly Item[]) => unknown[],
): BriefOpResult {
  const scene = typeof list === 'string' ? null : brief.scenes.find((s) => s.id === list.sceneId);
  const items: Item[] | undefined = typeof list === 'string' ? brief[list] : scene?.entities;
  if (!items || (id !== null && !items.some((item) => item.id === id))) {
    return staleEdit([typeof list === 'string' ? list : 'scenes'], 'this part is no longer in the brief');
  }
  const changed = change(items);
  if (typeof list === 'string') return { draft: { ...brief, [list]: changed } };
  return { draft: { ...brief, scenes: brief.scenes.map((s) => (s === scene ? { ...s, entities: changed } : s)) } };
}

export function addItem(brief: GameBrief, list: BriefList, item: object): BriefOpResult {
  return editList(brief, list, null, (items) => [...items, item]);
}

export function updateItem(brief: GameBrief, list: BriefList, id: string, patch: object): BriefOpResult {
  return editList(brief, list, id, (items) => items.map((item) => (item.id === id ? { ...item, ...patch, id } : item)));
}

export function removeItem(brief: GameBrief, list: BriefList, id: string): BriefOpResult {
  return editList(brief, list, id, (items) => items.filter((item) => item.id !== id));
}

export function moveItem(brief: GameBrief, list: BriefList, id: string, toIndex: number): BriefOpResult {
  return editList(brief, list, id, (items) => {
    const rest = items.filter((item) => item.id !== id);
    rest.splice(Math.max(0, toIndex), 0, ...items.filter((item) => item.id === id));
    return rest;
  });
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
  if (index < 0 || index > constraints.length || constraints[index] !== expected) {
    return staleEdit(['constraints', index], 'this constraint has changed since it was read');
  }
  const kept = next === undefined ? [] : [next];
  return { draft: { ...brief, constraints: [...constraints.slice(0, index), ...kept, ...constraints.slice(index + 1)] } };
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
  const decision = brief.openDecisions?.find((d) => d.id === id);
  if (!decision || (option !== undefined && !decision.options.includes(option))) {
    return staleEdit(['openDecisions'], 'this decision or option is no longer in the brief');
  }
  const rest = { ...brief, openDecisions: brief.openDecisions?.filter((d) => d !== decision) };
  if (option === undefined) return { draft: rest };
  const path = decision.path.split('.');
  const draft = setAt(rest, path, option);
  const written = path.reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], draft);
  return written === option ? { draft } : staleEdit(path, 'the part of the brief that this decision is about is gone');
}
