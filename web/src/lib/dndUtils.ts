/**
 * Utility functions for drag-and-drop operations in the scene hierarchy.
 */

import type { SceneGraph } from '@/stores/editorStore';

/**
 * Compute the set of invalid drop targets for a dragged entity.
 * Invalid targets include the entity itself and all its descendants.
 */
export function computeInvalidTargets(
  draggedId: string,
  sceneGraph: SceneGraph
): Set<string> {
  const invalid = new Set<string>();

  // Add self
  invalid.add(draggedId);

  // Add all descendants recursively
  const addDescendants = (id: string) => {
    const node = sceneGraph.nodes[id];
    if (node) {
      for (const childId of node.children) {
        invalid.add(childId);
        addDescendants(childId);
      }
    }
  };

  addDescendants(draggedId);
  return invalid;
}

/**
 * Drop zone type for the hierarchy.
 */
export type DropZone = 'before' | 'on' | 'after';

/**
 * Drop target information.
 */
export interface DropTarget {
  entityId: string | null; // null for root
  zone: 'before' | 'on' | 'after' | 'root';
  depth: number;
}

/** One `reparent_entity` command. The place is counted without the object itself. */
export interface HierarchyMove {
  entityId: string;
  newParentId: string | null;
  /** Left out: after the other children. */
  insertIndex: number | undefined;
}

/**
 * The engine keeps no order for the objects at the top level: `reparent_entity` reads
 * `insertIndex` only for a parent (`core/reparent.rs`). So nothing here offers a place
 * among them. Set this to false once the engine does.
 */
const TOP_LEVEL_ORDER_IS_FIXED = true;

const own = (graph: SceneGraph, id: string) => (Object.hasOwn(graph.nodes, id) ? graph.nodes[id] : undefined);
const parentOf = (graph: SceneGraph, id: string) => own(graph, id)?.parentId ?? null;
const childrenOf = (graph: SceneGraph, parentId: string | null) =>
  (parentId === null ? graph.rootIds : own(graph, parentId)?.children) ?? [];

/**
 * What moves together with `entityId`: the whole selection when it is part of one, else
 * only itself. In the order of the tree, and without objects that are in another one of
 * them, because those move along anyway.
 */
export function movingTogether(entityId: string, selectedIds: ReadonlySet<string>, graph: SceneGraph): string[] {
  const wanted = selectedIds.has(entityId) ? selectedIds : new Set([entityId]);
  const result: string[] = [];
  const walk = (ids: readonly string[]) => {
    for (const id of ids) {
      if (wanted.has(id)) result.push(id);
      else walk(childrenOf(graph, id));
    }
  };
  walk(graph.rootIds);
  return result;
}

/** Whether dropping `ids` there would change nothing that the engine can keep. */
export function isPlaceWithoutEffect(ids: readonly string[], target: DropTarget, graph: SceneGraph): boolean {
  if (!TOP_LEVEL_ORDER_IS_FIXED || target.zone === 'on') return false;
  const parentId = target.entityId === null ? null : parentOf(graph, target.entityId);
  return parentId === null && ids.every((id) => parentOf(graph, id) === null);
}

/** The line at the end of the tree, for a place among top-level rows that has no order. */
export function shownDropTarget(target: DropTarget, graph: SceneGraph): DropTarget {
  const isTopLevelPlace = target.entityId !== null && target.zone !== 'on' && parentOf(graph, target.entityId) === null;
  return TOP_LEVEL_ORDER_IS_FIXED && isTopLevelPlace ? { entityId: null, zone: 'root', depth: 0 } : target;
}

/**
 * The commands that bring `ids` to the target, one after the other and in their order.
 *
 * The engine applies them in turn, and counts each place without the object that moves.
 * So this keeps its own list of the children and counts in it.
 */
export function planMoves(ids: readonly string[], target: DropTarget, graph: SceneGraph): HierarchyMove[] {
  if (target.entityId === null || target.zone === 'root') {
    return ids.map((entityId) => ({ entityId, newParentId: null, insertIndex: undefined }));
  }
  if (target.zone === 'on') {
    const newParentId = target.entityId;
    return ids.map((entityId) => ({ entityId, newParentId, insertIndex: undefined }));
  }
  const newParentId = parentOf(graph, target.entityId);
  const list = [...childrenOf(graph, newParentId)];
  const moving = new Set(ids);
  // The first child that stays, from the target on: everything goes in front of it.
  let from = list.indexOf(target.entityId) + (target.zone === 'after' ? 1 : 0);
  while (from < list.length && moving.has(list[from])) from += 1;
  const anchor = list[from];
  return ids.map((entityId) => {
    const old = list.indexOf(entityId);
    if (old >= 0) list.splice(old, 1);
    const insertIndex = anchor === undefined ? list.length : list.indexOf(anchor);
    list.splice(insertIndex, 0, entityId);
    return { entityId, newParentId, insertIndex };
  });
}

export type MoveDirection = 'up' | 'down' | 'in' | 'out';

/**
 * Where the keyboard moves `ids`: a place up or down among the same children, into the
 * object before them, or out of their parent and behind it.
 * @returns The target, or the reason why there is none, for the author.
 */
export function keyboardTarget(ids: readonly string[], direction: MoveDirection, graph: SceneGraph): DropTarget | string {
  const parentId = parentOf(graph, ids[0]);
  const moving = new Set(ids);
  const siblings = childrenOf(graph, parentId);
  const first = siblings.indexOf(ids[0]);
  const last = siblings.findLastIndex((id) => moving.has(id));
  const previous = siblings.slice(0, first).findLast((id) => !moving.has(id));
  const next = siblings.slice(last + 1)[0];

  if (direction === 'out') {
    if (parentId === null) return 'It is at the top level already.';
    return { entityId: parentId, zone: 'after', depth: 0 };
  }
  if (direction === 'in') {
    return previous === undefined ? 'There is no object before it to put it into.' : { entityId: previous, zone: 'on', depth: 0 };
  }
  if (TOP_LEVEL_ORDER_IS_FIXED && parentId === null) return 'Objects at the top level cannot change their order yet.';
  if (direction === 'up') return previous === undefined ? 'It is the first one already.' : { entityId: previous, zone: 'before', depth: 0 };
  return next === undefined ? 'It is the last one already.' : { entityId: next, zone: 'after', depth: 0 };
}
