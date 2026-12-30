/**
 * Scene Hierarchy Panel component.
 *
 * Displays a tree view of all entities in the Bevy scene.
 * Supports selection, multi-select, visibility toggle, and context menu.
 */

'use client';

import { useState, useCallback, useRef, useMemo, useLayoutEffect, useId, memo, type MouseEvent, type KeyboardEvent } from 'react';
import { Layers, PackagePlus } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { useEditorStore, getCommandDispatcher, type SceneGraph } from '@/stores/editorStore';
import { SceneNode } from './SceneNode';
import { ContextMenu } from './ContextMenu';
import { HierarchySearch } from './HierarchySearch';
import {
  computeInvalidTargets,
  isPlaceWithoutEffect,
  keyboardTarget,
  type HierarchyMove,
  movingTogether,
  planMoves,
  shownDropTarget,
  type DropTarget,
  type MoveDirection,
} from '@/lib/dndUtils';
import { askToMove, describeUnmoved } from '@/lib/engine/reparentResults';
import { showError, showInfo } from '@/lib/toast';
import { filterHierarchy } from '@/lib/hierarchyFilter';

/**
 * Build a flat, depth-first list of visible entity IDs for keyboard navigation.
 * Respects expanded state and filter visibility.
 * @param rootIds Root entity IDs in display order.
 * @param graph Entity records and their ordered child references.
 * @param expandedIds Entities whose descendants are expanded.
 * @param visibleIds Optional filter membership; omitted means all existing nodes.
 * @returns Existing visible entity IDs in depth-first display order.
 */
export function flattenVisibleNodes(
  rootIds: string[],
  graph: SceneGraph,
  expandedIds: Set<string>,
  visibleIds?: Set<string>,
): string[] {
  const result: string[] = [];

  function walk(ids: string[]) {
    for (const id of ids) {
      if (visibleIds && !visibleIds.has(id)) continue;
      const node = graph.nodes[id];
      if (!node) continue;
      result.push(id);
      if (node.children.length > 0 && expandedIds.has(id)) {
        walk(node.children);
      }
    }
  }

  walk(rootIds);
  return result;
}

/**
 * Compute the next roving-tabindex position for a navigation key, given the
 * current index and the length of the flattened visible list.
 *
 * - ArrowDown / ArrowUp wrap around the ends.
 * - Home jumps to the first visible node, End to the last.
 * - Any other key returns null (caller should ignore it).
 *
 * Returns null when the list is empty.
 * @param key Navigation key; other keys are ignored.
 * @param currentIndex Current position, or -1 before the first focused row.
 * @param length Number of visible rows.
 * @returns The next wrapped/boundary index, or null for an empty list/other key.
 */
export function computeNavIndex(
  key: string,
  currentIndex: number,
  length: number,
): number | null {
  if (length === 0) return null;
  switch (key) {
    case 'ArrowDown':
      return currentIndex < length - 1 ? currentIndex + 1 : 0;
    case 'ArrowUp':
      return currentIndex > 0 ? currentIndex - 1 : length - 1;
    case 'Home':
      return 0;
    case 'End':
      return length - 1;
    default:
      return null;
  }
}

/** Alt and an arrow key moves the focused object, or the selection that it is part of. */
const MOVE_KEYS: Record<string, MoveDirection> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowRight: 'in',
  ArrowLeft: 'out',
};

/**
 * Renders the filtered scene tree with one roving row Tab stop (container only
 * when empty), visible-row arrow navigation and entity keyboard commands.
 * Inline rename owns its keys and restores row focus on completion/cancellation.
 * Removing a focused row restores a visible row or the empty tree without
 * stealing connected search/Inspector focus; V without Ctrl, Meta or Alt changes
 * visibility (Shift+V is also accepted).
 * @returns The named hierarchy tree, search and entity context menu.
 */
export const SceneHierarchy = memo(function SceneHierarchy() {
  const containerRef = useRef<HTMLDivElement>(null);

  const sceneGraph = useEditorStore((s) => s.sceneGraph);
  const selectedIds = useEditorStore((s) => s.selectedIds);
  const clearSelection = useEditorStore((s) => s.clearSelection);
  const selectEntity = useEditorStore((s) => s.selectEntity);
  const deleteSelectedEntities = useEditorStore((s) => s.deleteSelectedEntities);
  const duplicateSelectedEntity = useEditorStore((s) => s.duplicateSelectedEntity);
  const toggleVisibility = useEditorStore((s) => s.toggleVisibility);
  const renameEntity = useEditorStore((s) => s.renameEntity);
  const reparentEntity = useEditorStore((s) => s.reparentEntity);
  const hierarchyFilter = useEditorStore((s) => s.hierarchyFilter);
  const engineMode = useEditorStore((s) => s.engineMode);

  // Memoize filter results
  const filterResult = useMemo(() => {
    return filterHierarchy(sceneGraph, hierarchyFilter);
  }, [sceneGraph, hierarchyFilter]);

  const hasEntities = sceneGraph.rootIds.length > 0;
  const isFiltering = hierarchyFilter.trim().length > 0;

  // Keyboard navigation state
  const [focusedEntityId, setFocusedEntityId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  // expandedIds stores IDs that are COLLAPSED (toggled from default expanded).
  // Invert to get the actual expanded set: start with all IDs, remove toggled ones.
  const allNodeIds = useMemo(() => new Set(Object.keys(sceneGraph.nodes)), [sceneGraph]);
  const effectiveExpandedIds = useMemo(() => {
    const expanded = new Set(allNodeIds);
    for (const id of expandedIds) {
      expanded.delete(id);
    }
    return expanded;
  }, [allNodeIds, expandedIds]);

  const { ids: flatNodeIds, indexMap } = useMemo(() => {
    const ids = flattenVisibleNodes(
      isFiltering ? filterResult.filteredRootIds : sceneGraph.rootIds,
      sceneGraph,
      effectiveExpandedIds,
      isFiltering ? filterResult.visibleIds : undefined,
    );
    const map = new Map(ids.map((id, i) => [id, i]));
    return { ids, indexMap: map };
  }, [sceneGraph, effectiveExpandedIds, isFiltering, filterResult]);

  // Roving tabindex target: the focused row if it is still visible, otherwise
  // the first visible row. Exactly one row is in the tab order at a time.
  const rovingActiveId =
    focusedEntityId && indexMap.has(focusedEntityId)
      ? focusedEntityId
      : (flatNodeIds[0] ?? null);

  // Rename editing state (declared before handleKeyDown so F2 can reference it)
  const [editingEntityId, setEditingEntityId] = useState<string | null>(null);

  // Context menu state (declared before handleKeyDown so Shift+F10 can reference setContextMenu)
  const [contextMenu, setContextMenu] = useState<{
    isOpen: boolean;
    entityId: string | null;
    entityName: string | null;
    position: { x: number; y: number };
  }>({
    isOpen: false,
    entityId: null,
    entityName: null,
    position: { x: 0, y: 0 },
  });

  const toggleExpanded = useCallback((entityId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(entityId)) {
        next.delete(entityId);
      } else {
        next.add(entityId);
      }
      return next;
    });
  }, []);

  // Move DOM focus to a row by entity id. The target already exists in the DOM
  // (it is only tabIndex=-1), so it is programmatically focusable even before
  // React re-renders to flip its tabindex to 0.
  const focusRow = useCallback((entityId: string) => {
    const el = containerRef.current?.querySelector<HTMLElement>(
      `[data-tree-entity-id="${CSS.escape(entityId)}"]`,
    );
    el?.focus();
  }, []);

  const lastTreeFocus = useRef<HTMLElement | null>(null);
  const previousVisibleIds = useRef<string[]>([]);

  // Restore only focus lost by removing a focused row/control. A connected
  // search/Inspector target keeps its focus when filtering changes the tree.
  useLayoutEffect(() => {
    const previousIds = previousVisibleIds.current;
    previousVisibleIds.current = flatNodeIds;
    const previousFocus = lastTreeFocus.current;
    if (!focusedEntityId || !previousFocus ||
        previousFocus.isConnected || document.activeElement !== document.body) return;
    const previousIndex = Math.max(0, previousIds.indexOf(focusedEntityId));
    // An object that moved to another parent has a new row; it keeps the focus.
    const nextId = indexMap.has(focusedEntityId)
      ? focusedEntityId
      : flatNodeIds[Math.min(previousIndex, flatNodeIds.length - 1)];
    if (nextId) {
      // The native focus event updates the roving state through onRowFocus.
      focusRow(nextId);
    } else {
      containerRef.current?.querySelector<HTMLElement>('[role="tree"]')?.focus();
    }
  }, [flatNodeIds, indexMap, focusedEntityId, focusRow]);

  // Keep the roving index in sync when a row (or its icon-only control) is
  // focused by pointer or Tab, so keyboard navigation resumes from there.
  const handleRowFocus = useCallback((entityId: string) => {
    lastTreeFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setFocusedEntityId((prev) => (prev === entityId ? prev : entityId));
  }, []);

  // What a screen reader says about a move with the keyboard. A reason why there is no such
  // move is on the screen too, because then nothing else happens there.
  const [moveStatus, setMoveStatus] = useState({ text: '', isShown: false, count: 0 });
  const say = useCallback((text: string, isShown = false) => {
    setMoveStatus(({ count }) => ({ text, isShown, count: count + 1 }));
  }, []);
  const hideMoveStatus = useCallback(() => {
    setMoveStatus((status) => (status.isShown ? { ...status, text: '', isShown: false } : status));
  }, []);
  const moveHintId = useId();

  /**
   * Send the moves, and tell the author once what did not work.
   * @returns What to announce instead of the new place, or null when everything moved.
   */
  const sendMoves = useCallback(async (moves: readonly HierarchyMove[]): Promise<string | null> => {
    if (engineMode !== 'edit') {
      for (const move of moves) reparentEntity(move.entityId, move.newParentId, move.insertIndex);
      const text = 'The game is running. The move takes effect when you press Stop.';
      showInfo(text);
      return text;
    }
    const names = moves.map((move) => sceneGraph.nodes[move.entityId]?.name ?? 'An object');
    const answers = await Promise.all(moves.map((move) =>
      askToMove((requestId) => reparentEntity(move.entityId, move.newParentId, move.insertIndex, requestId))));
    const unmoved = describeUnmoved(answers.map((answer, i) => ({ name: names[i], answer })));
    if (!unmoved) return null;
    if (unmoved.refused) showError(unmoved.text, { id: 'reparent-refused' });
    else showInfo(unmoved.text);
    return unmoved.text;
  }, [sceneGraph, reparentEntity, engineMode]);

  const moveWithKeyboard = useCallback(async (entityId: string, direction: MoveDirection) => {
    const ids = movingTogether(entityId, selectedIds, sceneGraph);
    if (ids.length === 0) return;
    const nameOf = (id: string | null) => (id === null ? 'the top level' : sceneGraph.nodes[id]?.name ?? 'an object');
    const what = ids.length === 1 ? nameOf(ids[0]) : `${ids.length} objects`;
    const target = keyboardTarget(ids, direction, sceneGraph);
    if (typeof target === 'string') {
      say(`${what} not moved. ${target}`, true);
      return;
    }
    const moves = planMoves(ids, target, sceneGraph);
    const { newParentId } = moves[0];
    // Collapsed, it would hide the object that was just put into it.
    if (newParentId !== null) {
      setExpandedIds((collapsed) => new Set([...collapsed].filter((id) => id !== newParentId)));
    }
    const problem = await sendMoves(moves);
    if (problem) {
      say(problem);
      return;
    }
    const others = newParentId === null ? [] : (sceneGraph.nodes[newParentId]?.children ?? []).filter((id) => !ids.includes(id));
    // Only the last place is counted with all of them there; the others are in front of it.
    const lastIndex = moves[moves.length - 1].insertIndex ?? others.length + ids.length - 1;
    const place = newParentId === null ? '' : `, place ${lastIndex - ids.length + 2} of ${others.length + ids.length}`;
    say(`${what} moved. Now in ${nameOf(newParentId)}${place}.`);
  }, [selectedIds, sceneGraph, sendMoves, say]);

  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    if (flatNodeIds.length === 0) return;

    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && Object.hasOwn(MOVE_KEYS, e.key)) {
      if (editingEntityId) return;
      // Alt+Left and Alt+Right would leave the page.
      e.preventDefault();
      if (rovingActiveId) void moveWithKeyboard(rovingActiveId, MOVE_KEYS[e.key]);
      return;
    }

    const currentIndex = focusedEntityId ? (indexMap.get(focusedEntityId) ?? -1) : -1;

    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp':
      case 'Home':
      case 'End': {
        // Skip while an inline rename is active: moving DOM focus to another
        // row via focusRow() below would blur the rename input and commit it
        // with whatever partial text is currently typed.
        if (editingEntityId) return;
        e.preventDefault();
        const nextIndex = computeNavIndex(e.key, currentIndex, flatNodeIds.length);
        if (nextIndex !== null) {
          const nextId = flatNodeIds[nextIndex];
          setFocusedEntityId(nextId);
          focusRow(nextId);
        }
        break;
      }
      case 'ArrowRight': {
        // Same rename-in-progress guard as above: expanding to a child row
        // would call focusRow() and blur the active rename input.
        if (editingEntityId) return;
        e.preventDefault();
        if (focusedEntityId) {
          const node = sceneGraph.nodes[focusedEntityId];
          if (node?.children.length) {
            // If collapsed, expand. If already expanded, move to first child
            if (!effectiveExpandedIds.has(focusedEntityId)) {
              toggleExpanded(focusedEntityId);
            } else {
              const firstVisibleChild = node.children.find((id) => indexMap.has(id));
              if (firstVisibleChild) {
                setFocusedEntityId(firstVisibleChild);
                focusRow(firstVisibleChild);
              }
            }
          }
        }
        break;
      }
      case 'ArrowLeft': {
        // Same rename-in-progress guard: moving focus to the parent row
        // would call focusRow() and blur the active rename input.
        if (editingEntityId) return;
        e.preventDefault();
        if (focusedEntityId) {
          const node = sceneGraph.nodes[focusedEntityId];
          if (node?.children.length && effectiveExpandedIds.has(focusedEntityId)) {
            // Collapse if expanded
            toggleExpanded(focusedEntityId);
          } else if (node?.parentId) {
            // Move to parent
            setFocusedEntityId(node.parentId);
            focusRow(node.parentId);
          }
        }
        break;
      }
      case 'Enter': {
        e.preventDefault();
        if (focusedEntityId) {
          selectEntity(focusedEntityId, e.ctrlKey || e.metaKey ? 'toggle' : 'replace');
        }
        break;
      }
      case 'Delete': {
        e.preventDefault();
        if (focusedEntityId && selectedIds.has(focusedEntityId)) {
          deleteSelectedEntities();
        }
        break;
      }
      case 'F2': {
        e.preventDefault();
        if (focusedEntityId) {
          setEditingEntityId(focusedEntityId);
        }
        break;
      }
      case 'v':
      case 'V': {
        // Keyboard path for the visibility toggle. The per-row eye button is
        // tabIndex=-1 (single-tab-stop tree), so this is how keyboard users
        // hide/show the focused entity. Skip while an inline rename is active
        // so the keystroke goes to the text field, not the toggle.
        if (editingEntityId || e.ctrlKey || e.metaKey || e.altKey) return;
        if (focusedEntityId) {
          e.preventDefault();
          toggleVisibility(focusedEntityId);
        }
        break;
      }
      case 'F10': {
        // Shift+F10: open context menu for focused entity (keyboard right-click)
        if (e.shiftKey && focusedEntityId) {
          e.preventDefault();
          const node = sceneGraph.nodes[focusedEntityId];
          if (node) {
            // Position at the panel's center-ish area
            const panel = containerRef.current;
            const rect = panel?.getBoundingClientRect();
            setContextMenu({
              isOpen: true,
              entityId: focusedEntityId,
              entityName: node.name,
              position: {
                x: (rect?.left ?? 100) + 60,
                y: (rect?.top ?? 100) + 40,
              },
            });
          }
        }
        break;
      }
      default:
        return; // Don't prevent default for unhandled keys
    }
  }, [flatNodeIds, indexMap, focusedEntityId, sceneGraph, effectiveExpandedIds, toggleExpanded, selectEntity, selectedIds, deleteSelectedEntities, setEditingEntityId, focusRow, toggleVisibility, editingEntityId, rovingActiveId, moveWithKeyboard]);

  // Drag state
  const [dragState, setDragState] = useState<{
    isDragging: boolean;
    draggedEntityId: string | null;
    /** All that move: the selection, when the dragged object is part of it. */
    movingIds: string[];
    invalidTargetIds: Set<string>;
  }>({
    isDragging: false,
    draggedEntityId: null,
    movingIds: [],
    invalidTargetIds: new Set(),
  });

  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);

  // Close context menu callback
  const closeContextMenu = useCallback(() => {
    setContextMenu((prev) => ({ ...prev, isOpen: false }));
  }, []);

  // Click on empty space clears selection
  const handleBackgroundClick = useCallback(
    (e: MouseEvent) => {
      // Only clear if clicking directly on the background, not on a node
      if (e.target === e.currentTarget) {
        clearSelection();
        closeContextMenu();
      }
    },
    [clearSelection, closeContextMenu]
  );

  // Close context menu when right-clicking on background
  const handleBackgroundContextMenu = useCallback(
    (e: MouseEvent) => {
      if (e.target === e.currentTarget) {
        e.preventDefault();
        closeContextMenu();
      }
    },
    [closeContextMenu]
  );

  const handleContextMenu = useCallback(
    (data: { entityId: string; entityName: string; position: { x: number; y: number } }) => {
      setContextMenu({
        isOpen: true,
        entityId: data.entityId,
        entityName: data.entityName,
        position: data.position,
      });
    },
    []
  );

  // Context menu actions
  const handleRename = useCallback(() => {
    if (contextMenu.entityId) {
      // Close context menu and enable inline editing
      setEditingEntityId(contextMenu.entityId);
    }
  }, [contextMenu.entityId]);

  const handleFocus = useCallback(() => {
    if (contextMenu.entityId) {
      // Route through the store dispatcher so the command is tracked and goes
      // through the same path as all other engine operations (undo/event/analytics).
      const dispatch = getCommandDispatcher();
      if (dispatch) {
        dispatch('focus_camera', { entityId: contextMenu.entityId });
      }
    }
  }, [contextMenu.entityId]);

  const handleDuplicate = useCallback(() => {
    if (contextMenu.entityId) {
      // If entity is already in multi-selection, duplicate from current selection
      // Otherwise, select just this entity first
      if (!selectedIds.has(contextMenu.entityId)) {
        selectEntity(contextMenu.entityId, 'replace');
      }
      duplicateSelectedEntity();
    }
  }, [contextMenu.entityId, selectedIds, selectEntity, duplicateSelectedEntity]);

  const handleDelete = useCallback(() => {
    if (contextMenu.entityId) {
      // If entity is already in multi-selection, delete all selected
      // Otherwise, select just this entity first
      if (!selectedIds.has(contextMenu.entityId)) {
        selectEntity(contextMenu.entityId, 'replace');
      }
      deleteSelectedEntities();
    }
  }, [contextMenu.entityId, selectedIds, selectEntity, deleteSelectedEntities]);

  // Drag handlers
  const handleDragStart = useCallback((entityId: string) => {
    const movingIds = movingTogether(entityId, selectedIds, sceneGraph);
    const invalidIds = new Set(movingIds.flatMap((id) => [...computeInvalidTargets(id, sceneGraph)]));
    setDragState({
      isDragging: true,
      draggedEntityId: entityId,
      movingIds,
      invalidTargetIds: invalidIds,
    });
  }, [sceneGraph, selectedIds]);

  const handleDragEnd = useCallback(() => {
    setDragState({
      isDragging: false,
      draggedEntityId: null,
      movingIds: [],
      invalidTargetIds: new Set(),
    });
    setDropTarget(null);
  }, []);

  /** Remember where a drop would land. Null: nowhere, and no line is shown. */
  const handleDragOver = useCallback((target: DropTarget | null) => {
    const hasEffect = target !== null && !isPlaceWithoutEffect(dragState.movingIds, target, sceneGraph);
    setDropTarget(hasEffect ? shownDropTarget(target, sceneGraph) : null);
  }, [dragState.movingIds, sceneGraph]);

  const handleDrop = useCallback(() => {
    if (dropTarget) void sendMoves(planMoves(dragState.movingIds, dropTarget, sceneGraph));
    handleDragEnd();
  }, [dragState.movingIds, dropTarget, sceneGraph, sendMoves, handleDragEnd]);

  // The empty area below the rows: the top level.
  const handleRootDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    handleDrop();
  }, [handleDrop]);

  const handleRootDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    if (dragState.isDragging) handleDragOver({ entityId: null, zone: 'root', depth: 0 });
  }, [dragState.isDragging, handleDragOver]);

  const isRootDrop = dragState.isDragging && dropTarget?.zone === 'root';

  return (
    <div ref={containerRef} className="flex flex-col h-full relative">
      {/* Header */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-[var(--sf-border)]">
        <Layers className="w-4 h-4 text-neutral-400" />
        <span className="text-sm font-medium text-neutral-300">Scene Hierarchy</span>
        {selectedIds.size > 0 && (
          <span className="text-xs text-neutral-500 ml-auto">
            {selectedIds.size} selected
          </span>
        )}
      </div>

      {/* Search input */}
      <HierarchySearch matchCount={isFiltering ? filterResult.matchCount : undefined} />

      {/* Tree view.
          role="tree" stays on this container even when the scene is empty. The
          empty-scene and no-match UI is rendered as a SIBLING (below), never a
          child, so an empty tree has zero non-treeitem children: axe treats an
          empty tree as reviewable-incomplete (its aria-required-children
          `reviewEmpty` list contains "tree"), not a critical
          aria-required-children violation. Putting the EmptyState back inside
          this node is what tripped that violation (#9875 review). */}
      <div
        className={`${hasEntities ? 'flex-1 ' : ''}overflow-y-auto py-1 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--sf-accent)]${isRootDrop ? ' ring-2 ring-inset ring-blue-500' : ''}`}
        data-editor-region="hierarchy"
        tabIndex={flatNodeIds.length === 0 ? 0 : -1}
        onFocus={(event) => {
          if (event.target === event.currentTarget && flatNodeIds.length === 0) {
            setFocusedEntityId(null);
          }
        }}
        role="tree"
        aria-label="Scene hierarchy"
        aria-describedby={moveHintId}
        onClick={handleBackgroundClick}
        onContextMenu={handleBackgroundContextMenu}
        onKeyDown={(event) => {
          if (!event.altKey) hideMoveStatus();
          handleKeyDown(event);
        }}
        onBlur={hideMoveStatus}
        onDragOver={handleRootDragOver}
        onDrop={handleRootDrop}
      >
        {hasEntities &&
          filterResult.filteredRootIds.map((rootId) => {
            const node = sceneGraph.nodes[rootId];
            if (!node) return null;
            return (
              <SceneNode
                key={rootId}
                node={node}
                depth={0}
                onContextMenu={handleContextMenu}
                editingEntityId={editingEntityId}
                onEditComplete={(newName) => {
                  const editedId = editingEntityId;
                  if (newName && editedId) {
                    renameEntity(editedId, newName);
                  }
                  setEditingEntityId(null);
                  // Return focus to the row so keyboard users are not dropped
                  // back to the top of the document after an inline rename or
                  // an Escape-cancel (Escape discards the unconfirmed edit).
                  if (editedId) {
                    requestAnimationFrame(() => focusRow(editedId));
                  }
                }}
                isDragging={dragState.isDragging}
                draggedEntityId={dragState.draggedEntityId}
                invalidTargetIds={dragState.invalidTargetIds}
                dropTarget={dropTarget}
                onDragStart={handleDragStart}
                onDragEnd={handleDragEnd}
                onDragOver={handleDragOver}
                onDrop={handleDrop}
                filterTerm={isFiltering ? hierarchyFilter : undefined}
                matchingIds={isFiltering ? filterResult.matchingIds : undefined}
                visibleIds={isFiltering ? filterResult.visibleIds : undefined}
                focusedEntityId={focusedEntityId}
                onToggleExpand={toggleExpanded}
                expandedIds={effectiveExpandedIds}
                rovingActiveId={rovingActiveId}
                onRowFocus={handleRowFocus}
              />
            );
          })}

        {/* Sticks to the lower edge, because the end of a long tree is not in view. */}
        {isRootDrop && (
          <div aria-hidden="true" data-drop-line="root" className="sticky bottom-0 mx-0.5 mt-2 border-t-2 border-blue-500 bg-[var(--sf-bg-surface)] px-2 py-0.5 text-[10px] text-blue-300">
            Top level
          </div>
        )}
      </div>

      <p id={moveHintId} hidden>
        Alt with an arrow key moves the object: up, down, right into the object before it, left out of its parent.
      </p>
      {/* A new element for each message: the same text twice is otherwise said only once. */}
      <p role="status" className={moveStatus.isShown ? 'border-t border-[var(--sf-border)] px-3 py-1.5 text-xs text-amber-300' : 'sr-only'}>
        <span key={moveStatus.count}>{moveStatus.text}</span>
      </p>

      {/* Empty-scene / no-match states — siblings of the tree, never its
          children, so they cannot trip aria-required-children on role="tree". */}
      {!hasEntities &&
        (isFiltering ? (
          <div className="flex flex-col items-center justify-center h-32 text-neutral-500 text-sm">
            <span>No matching entities</span>
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center p-4">
            <EmptyState
              icon={PackagePlus}
              title="No entities yet"
              description="Add entities using the toolbar above, or ask AI to build a scene for you"
            />
          </div>
        ))}

      {/* Context Menu */}
      {contextMenu.isOpen && contextMenu.entityId && contextMenu.entityName && (
        <ContextMenu
          isOpen={contextMenu.isOpen}
          position={contextMenu.position}
          onClose={closeContextMenu}
          onRename={handleRename}
          onFocus={handleFocus}
          onDuplicate={handleDuplicate}
          onDelete={handleDelete}
          selectionCount={contextMenu.entityId && selectedIds.has(contextMenu.entityId) ? selectedIds.size : 1}
        />
      )}
    </div>
  );
});
