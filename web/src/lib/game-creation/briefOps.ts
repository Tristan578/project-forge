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

/** `STALE_EDIT` and `LOCKED` are about a change, and the last two compare a brief with limits, so `validateBrief` does not report them. */
export interface BriefEditIssue extends Omit<BriefIssue, 'code'> {
  code: BriefIssueCode | 'STALE_EDIT' | 'LOCKED' | 'BUDGET_EXCEEDED' | 'TIER_ASSET_CAP';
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

interface BriefPart {
  id: string | undefined;
  /** What the author knows it by. */
  name: string;
  path: BriefIssuePath;
  item: Item;
}

/** Everything with an id: systems, scenes, entities and assets. */
function partsOf(brief: GameBrief | null): BriefPart[] {
  if (!brief) return [];
  const part = (item: Item, name: string, path: BriefIssuePath): BriefPart => ({ id: item.id, name, path, item });
  return [
    ...brief.systems.map((system, i) => part(system, system.type, ['systems', i])),
    ...brief.scenes.flatMap((scene, i) => [
      part(scene, scene.name, ['scenes', i]),
      ...scene.entities.map((entity, k) => part(entity, entity.name, ['scenes', i, 'entities', k])),
    ]),
    ...brief.assetManifest.map((asset, i) => part(asset, asset.description, ['assetManifest', i])),
  ];
}

export const briefPartName = (brief: GameBrief | null, id: string) => partsOf(brief).find((part) => part.id === id)?.name;

/** The locked parts that are there. One that the author removed leaves its id behind, for Undo. */
export const lockedParts = (brief: GameBrief | null) => partsOf(brief).filter(({ id }) => brief?.lockedIds?.includes(id!));

/** Locks a part against the assistant, or unlocks it. */
export function setLocked(brief: GameBrief, id: string, isLocked: boolean): BriefOpResult {
  if (!partsOf(brief).some((part) => part.id === id)) return staleEdit([], 'this part is no longer in the brief');
  const others = lockedParts(brief).map((part) => part.id).filter((other) => other !== id);
  return { draft: { ...brief, lockedIds: isLocked ? [...others, id] : others } };
}

/**
 * Why the assistant may not make `next` of `brief`: a locked part would change or go. A scene
 * has its entities in it, so a locked scene protects them. Compared as a whole, so that no
 * command, also a later one, has to think of it.
 */
export function brokenLock(brief: GameBrief | null, next: GameBrief | null): BriefEditIssue | null {
  const after = partsOf(next);
  const broken = lockedParts(brief).find(({ id, item }) => JSON.stringify(after.find((part) => part.id === id)?.item) !== JSON.stringify(item));
  if (!broken) return null;
  return { path: broken.path, message: `"${broken.name}" is locked by the creator, who can unlock it in the Game Brief panel`, code: 'LOCKED', severity: 'error' };
}

/** Why the assistant may not put another brief in the place of this one, or `null`. */
export function whyLocked(brief: GameBrief | null): string | null {
  const names = lockedParts(brief).map(({ name }) => `"${name}"`);
  if (names.length === 0) return null;
  const more = names.length > 3 ? ` and ${names.length - 3} more` : '';
  return `The AI cannot replace this brief while parts of it are locked: ${names.slice(0, 3).join(', ')}${more}. Unlock them in the Game Brief panel first.`;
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
