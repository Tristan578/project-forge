/**
 * Individual tree node component for the scene hierarchy.
 *
 * Renders a single entity with its children recursively.
 * Supports selection, visibility toggle, expand/collapse, context menu, and inline editing.
 */

'use client';

import { Fragment, useState, useCallback, useEffect, useRef, useId, type MouseEvent } from 'react';
import { ChevronRight, ChevronDown, Eye, EyeOff, Box, Sun, Camera, Layers } from 'lucide-react';
import { useEditorStore, type SceneNode as SceneNodeData } from '@/stores/editorStore';
import type { DropTarget, DropZone } from '@/lib/dndUtils';
import { HighlightedText } from './HighlightedText';

/** Recursive entity row data, shared rename/focus state and interaction callbacks. */
interface SceneNodeProps {
  /** Entity record rendered by this row. */
  node: SceneNodeData;
  /** Zero-based nesting depth used for indentation and aria-level. */
  depth: number;
  /** Opens actions for this row at the supplied pointer position. */
  onContextMenu: (data: {
    entityId: string;
    entityName: string;
    position: { x: number; y: number };
  }) => void;
  /** Enables editing when this row is rendered without a shared edit target. */
  isEditing?: boolean | undefined;
  /** Shared recursive rename target: undefined uses standalone isEditing; null disables editing. */
  editingEntityId?: string | null | undefined;
  /** Receives a trimmed name to commit, or null to cancel/ignore an empty name. */
  onEditComplete?: ((newName: string | null) => void) | undefined;
  // Drag-related props
  /** Whether a hierarchy drag interaction is active. */
  isDragging?: boolean | undefined;
  /** Entity currently being moved, or null. */
  draggedEntityId?: string | null | undefined;
  /** Entities that cannot receive the dragged entity. */
  invalidTargetIds?: Set<string> | undefined;
  /** Where a drop would land, in any row of the tree. */
  dropTarget?: DropTarget | null | undefined;
  /** Begins dragging the supplied entity identity/name. */
  onDragStart?: ((entityId: string, entityName: string) => void) | undefined;
  /** Ends the active hierarchy drag. */
  onDragEnd?: (() => void) | undefined;
  /** Updates the candidate place, or null where nothing can be dropped. */
  onDragOver?: ((target: DropTarget | null) => void) | undefined;
  /** Drops at the last candidate place. */
  onDrop?: (() => void) | undefined;
  // Filter-related props
  /** Optional search text highlighted within entity names. */
  filterTerm?: string | undefined;
  /** Optional entities whose names match the current search. */
  matchingIds?: Set<string> | undefined;
  /** Optional filter membership used to omit nonvisible descendants. */
  visibleIds?: Set<string> | undefined;
  // Keyboard navigation props
  /** Entity to highlight and scroll into view; parent moves DOM focus separately. */
  focusedEntityId?: string | null | undefined;
  /** Requests a controlled expansion toggle for the supplied entity. */
  onToggleExpand?: ((entityId: string) => void) | undefined;
  /** Controlled expanded entities; omitted uses local state, initially expanded. */
  expandedIds?: Set<string> | undefined;
  /**
   * The entity id that currently holds the roving tabindex. Exactly one visible
   * row has tabIndex=0; every other row has tabIndex=-1 (ARIA tree pattern).
   */
  rovingActiveId?: string | null | undefined;
  /** Called when DOM focus lands on this row (keeps the roving index in sync). */
  onRowFocus?: ((entityId: string) => void) | undefined;
}

// Icon mapping based on component types or entity names
function getEntityIconName(node: SceneNodeData): 'camera' | 'sun' | 'layers' | 'box' {
  const name = node.name.toLowerCase();

  if (name.includes('camera')) return 'camera';
  if (name.includes('light') || name.includes('sun')) return 'sun';
  if (name.includes('ground') || name.includes('plane')) return 'layers';

  // Default to box for meshes
  return 'box';
}

// Static icon component
function EntityIcon({ type, className }: { type: 'camera' | 'sun' | 'layers' | 'box'; className?: string }) {
  switch (type) {
    case 'camera':
      return <Camera className={className} />;
    case 'sun':
      return <Sun className={className} />;
    case 'layers':
      return <Layers className={className} />;
    case 'box':
    default:
      return <Box className={className} />;
  }
}

/**
 * Renders an entity and its expanded, filtered descendants. Shared edit/focus
 * state and callbacks propagate recursively so child renames target the same
 * owner; the text input isolates keys from entity commands.
 * @param props Entity/depth, interaction callbacks and optional shared tree state.
 * @returns An accessible treeitem, row controls and optional child group.
 */
export function SceneNode({
  node,
  depth,
  onContextMenu,
  isEditing: standaloneIsEditing = false,
  editingEntityId,
  onEditComplete,
  isDragging,
  draggedEntityId,
  invalidTargetIds,
  dropTarget,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  filterTerm,
  matchingIds,
  visibleIds,
  focusedEntityId,
  onToggleExpand,
  expandedIds,
  rovingActiveId,
  onRowFocus,
}: SceneNodeProps) {
  // Use external expanded state if provided, otherwise local state
  const [localExpanded, setLocalExpanded] = useState(true);
  const isExpanded = expandedIds ? expandedIds.has(node.entityId) : localExpanded;
  const inputRef = useRef<HTMLInputElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  // Use a lazy initializer to avoid the linter warning
  const [editValue, setEditValue] = useState(() => node.name);
  const [editSessionEntityId, setEditSessionEntityId] = useState<string | null>(null);
  const isEditing = editingEntityId !== undefined
    ? editingEntityId === node.entityId
    : standaloneIsEditing;

  const selectedIds = useEditorStore((s) => s.selectedIds);
  const primaryId = useEditorStore((s) => s.primaryId);
  const sceneGraph = useEditorStore((s) => s.sceneGraph);
  const selectEntity = useEditorStore((s) => s.selectEntity);
  const selectRange = useEditorStore((s) => s.selectRange);
  const toggleVisibility = useEditorStore((s) => s.toggleVisibility);

  const isSelected = selectedIds.has(node.entityId);
  const isPrimary = primaryId === node.entityId;
  const hasChildren = node.children.length > 0;
  const visibleChildIds = node.children.filter((childId) => !visibleIds || visibleIds.has(childId));
  const showChildGroup = isExpanded && visibleChildIds.length > 0;
  // The child group is a DOM SIBLING of this treeitem, owned through
  // aria-owns, not a DOM child. axe-core 4.14's label-content-name-mismatch
  // (WCAG 2.5.3) reads a treeitem's visible text from its DOM subtree, so a
  // nested group made an expanded parent's text "Player Sword" against its
  // aria-label "Player" (#10465). aria-owns keeps the accessibility tree
  // tree > treeitem > group > treeitem that aria-required-children needs (#9677).
  const childGroupId = useId();

  const iconType = getEntityIconName(node);

  // Keyboard focus state — scroll into view when focused via keyboard
  const isFocused = focusedEntityId === node.entityId;
  useEffect(() => {
    if (isFocused && rowRef.current) {
      rowRef.current.scrollIntoView({ block: 'nearest' });
    }
  }, [isFocused]);

  // Roving tabindex: exactly one visible row is in the tab order at a time.
  // Fall back to isFocused only when no explicit roving id is supplied (e.g.
  // SceneNode rendered in isolation).
  const isRovingActive =
    rovingActiveId != null ? rovingActiveId === node.entityId : isFocused;

  // Sync the roving index when focus lands on THIS row (including its own
  // icon-only controls). Child rows render in a sibling group (aria-owns), so
  // their focus never bubbles here; the owner check guards the row's own
  // controls and keeps this correct if the markup changes again.
  const handleRowFocus = useCallback(
    (e: React.FocusEvent<HTMLDivElement>) => {
      const owner = (e.target as HTMLElement).closest('[data-tree-entity-id]');
      if (owner?.getAttribute('data-tree-entity-id') === node.entityId) {
        onRowFocus?.(node.entityId);
      }
    },
    [node.entityId, onRowFocus],
  );

  // Drag state
  const isInvalidTarget = invalidTargetIds?.has(node.entityId) ?? false;
  const isBeingDragged = draggedEntityId === node.entityId;
  const isDropTarget = dropTarget?.entityId === node.entityId;

  // Track when editing starts for a specific entity
  if (isEditing && editSessionEntityId !== node.entityId) {
    setEditSessionEntityId(node.entityId);
    setEditValue(node.name);
  } else if (!isEditing && editSessionEntityId === node.entityId) {
    setEditSessionEntityId(null);
  }

  // Focus input when editing starts
  useEffect(() => {
    if (isEditing && inputRef.current) {
      // Use requestAnimationFrame to ensure DOM is ready
      requestAnimationFrame(() => {
        if (inputRef.current) {
          inputRef.current.focus();
          inputRef.current.select();
        }
      });
    }
  }, [isEditing]);

  const handleClick = useCallback(
    (e: MouseEvent) => {
      e.stopPropagation();

      if (e.shiftKey && primaryId) {
        // Shift+Click: select range
        selectRange(primaryId, node.entityId);
      } else if (e.ctrlKey || e.metaKey) {
        // Ctrl+Click: toggle selection
        selectEntity(node.entityId, 'toggle');
      } else {
        // Normal click: replace selection
        selectEntity(node.entityId, 'replace');
      }
    },
    [node.entityId, primaryId, selectEntity, selectRange]
  );

  const handleVisibilityClick = useCallback(
    (e: MouseEvent) => {
      e.stopPropagation();
      toggleVisibility(node.entityId);
    },
    [node.entityId, toggleVisibility]
  );

  const handleExpandClick = useCallback(
    (e: MouseEvent) => {
      e.stopPropagation();
      if (onToggleExpand) {
        onToggleExpand(node.entityId);
      } else {
        setLocalExpanded((prev) => !prev);
      }
    },
    [node.entityId, onToggleExpand]
  );

  const handleContextMenuClick = useCallback(
    (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();

      // Select the entity if not already selected
      if (!isSelected) {
        selectEntity(node.entityId, 'replace');
      }

      // Open context menu via callback prop
      onContextMenu({
        entityId: node.entityId,
        entityName: node.name,
        position: { x: e.clientX, y: e.clientY },
      });
    },
    [node.entityId, node.name, isSelected, selectEntity, onContextMenu]
  );

  const handleEditKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      // Text editing owns its keys; Delete, Enter and context-menu shortcuts
      // must not bubble into the hierarchy's entity commands.
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        onEditComplete?.(editValue.trim() || null);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onEditComplete?.(null); // Cancel
      }
    },
    [editValue, onEditComplete]
  );

  const handleEditBlur = useCallback(() => {
    onEditComplete?.(editValue.trim() || null);
  }, [editValue, onEditComplete]);

  // Drag handlers
  const getDropZone = useCallback((e: React.DragEvent): DropZone => {
    if (!rowRef.current) return 'on';

    const rect = rowRef.current.getBoundingClientRect();
    const y = e.clientY - rect.top;
    const height = rect.height;
    const threshold = height * 0.2; // 20% top/bottom for before/after

    if (y < threshold) return 'before';
    if (y > height - threshold) return 'after';
    return 'on';
  }, []);

  const handleDragStart = useCallback((e: React.DragEvent) => {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', node.entityId);
    onDragStart?.(node.entityId, node.name);
  }, [node.entityId, node.name, onDragStart]);

  const handleDragEnd = useCallback(() => {
    onDragEnd?.();
  }, [onDragEnd]);

  const firstChildId = showChildGroup ? visibleChildIds[0] : undefined;
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    // The tree around the rows takes this event for a drop at the top level.
    e.stopPropagation();

    if (isInvalidTarget || isBeingDragged) {
      e.dataTransfer.dropEffect = 'none';
      onDragOver?.(null);
      return;
    }

    e.dataTransfer.dropEffect = 'move';
    const zone = getDropZone(e);
    // Below an open row comes its first child, so that is where the object goes.
    if (zone === 'after' && firstChildId !== undefined) onDragOver?.({ entityId: firstChildId, zone: 'before', depth: depth + 1 });
    else onDragOver?.({ entityId: node.entityId, zone, depth });
  };

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();

    if (isInvalidTarget || isBeingDragged) return;

    onDrop?.();
  }, [isInvalidTarget, isBeingDragged, onDrop]);

  // Get selection styling. The focus ring is driven by React state (not
  // :focus-visible) so it renders reliably for programmatic/keyboard focus,
  // which the browser does not always treat as focus-visible (lesson #11).
  const getSelectionClasses = () => {
    const focus = isFocused ? ' ring-2 ring-inset ring-[var(--sf-accent)]' : '';
    if (isPrimary) {
      return 'bg-blue-600/30 border-l-2 border-blue-500' + focus;
    }
    if (isSelected) {
      return 'bg-blue-600/15 border-l-2 border-blue-400/50' + focus;
    }
    return 'hover:bg-white/5 border-l-2 border-transparent' + focus;
  };

  // Get visibility styling
  const getVisibilityClasses = () => {
    if (!node.visible) {
      return 'opacity-50';
    }
    return '';
  };

  // Get drag styling
  const getDragClasses = () => {
    if (isBeingDragged) {
      return 'opacity-50';
    }
    if (isDragging && isInvalidTarget) {
      return 'opacity-40 cursor-not-allowed';
    }
    if (isDropTarget && dropTarget?.zone === 'on') {
      return 'bg-blue-500/20 ring-1 ring-blue-500';
    }
    return '';
  };

  return (
    <Fragment>
      <div
        role="treeitem"
        aria-selected={isSelected}
        aria-expanded={hasChildren ? isExpanded : undefined}
        aria-level={depth + 1}
        aria-label={node.name}
        aria-owns={showChildGroup ? childGroupId : undefined}
        data-tree-entity-id={node.entityId}
        tabIndex={isRovingActive ? 0 : -1}
        onFocus={handleRowFocus}
        className={`outline-none ${getVisibilityClasses()}`}
      >
        {/* Drop indicator BEFORE */}
        {isDropTarget && dropTarget?.zone === 'before' && (
          <div
            aria-hidden="true"
            data-drop-line={dropTarget.zone}
            className="h-0.5 bg-blue-500 rounded-full"
            style={{ marginLeft: `${depth * 16 + 8}px` }}
          />
        )}

        <div
          ref={rowRef}
          draggable={!isEditing}
          className={`flex items-center gap-1 px-2 py-1 cursor-grab select-none ${getSelectionClasses()} ${getDragClasses()}`}
          style={{ paddingLeft: `${depth * 16 + 8}px` }}
          onClick={handleClick}
          onContextMenu={handleContextMenuClick}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onDragOver={handleDragOver}
          onDrop={handleDrop}
        >
          {/* Expand/collapse chevron */}
          <button
            className={`w-4 h-4 flex items-center justify-center rounded text-neutral-500 hover:text-neutral-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)] ${
              !hasChildren ? 'invisible' : ''
            }`}
            onClick={handleExpandClick}
            aria-label={isExpanded ? `Collapse ${node.name}` : `Expand ${node.name}`}
            // ARIA tree is a composite widget with a single tab stop (the roving
            // treeitem). Descendant controls must NOT be independent page Tab
            // stops on every row, which would defeat the roving tabindex — so the
            // chevron is unconditionally -1 and driven by the row's Arrow keys
            // (Right expands, Left collapses) plus pointer clicks.
            tabIndex={-1}
          >
            {isExpanded ? (
              <ChevronDown className="w-3 h-3" />
            ) : (
              <ChevronRight className="w-3 h-3" />
            )}
          </button>

          {/* Visibility toggle */}
          <button
            className="w-4 h-4 flex items-center justify-center rounded text-neutral-500 hover:text-neutral-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)]"
            onClick={handleVisibilityClick}
            title={node.visible ? 'Hide entity' : 'Show entity'}
            aria-label={node.visible ? `Hide ${node.name}` : `Show ${node.name}`}
            aria-pressed={!node.visible}
            // Single-tab-stop tree: the eye toggle is not an independent Tab stop
            // on every row. Keyboard users toggle visibility with the "V" key on
            // the focused row (see SceneHierarchy handleKeyDown); pointer users
            // click it directly.
            tabIndex={-1}
          >
            {node.visible ? (
              <Eye className="w-3 h-3" />
            ) : (
              <EyeOff className="w-3 h-3" />
            )}
          </button>

          {/* Entity icon */}
          <EntityIcon type={iconType} className="w-4 h-4 text-neutral-400" />

          {/* Entity name (with inline editing support) */}
          {isEditing ? (
            <input
              ref={inputRef}
              type="text"
              aria-label={`Rename ${node.name}`}
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              onKeyDown={handleEditKeyDown}
              onBlur={handleEditBlur}
              onClick={(e) => e.stopPropagation()}
              className="
                flex-1 min-w-0 text-sm bg-neutral-700 text-white
                border border-blue-500 rounded px-1 py-0.5
                outline-none focus:ring-1 focus:ring-blue-400
              "
            />
          ) : (
            <HighlightedText
              text={node.name}
              highlight={filterTerm}
              className={`text-sm truncate ${
                isPrimary ? 'text-white font-medium' : matchingIds?.has(node.entityId) ? 'text-neutral-200' : 'text-neutral-300'
              } ${filterTerm && !matchingIds?.has(node.entityId) ? 'opacity-60' : ''}`}
            />
          )}
        </div>

        {/* Drop indicator AFTER. An open row has none: see handleDragOver. */}
        {isDropTarget && dropTarget?.zone === 'after' && (
          <div
            aria-hidden="true"
            data-drop-line={dropTarget.zone}
            className="h-0.5 bg-blue-500 rounded-full"
            style={{ marginLeft: `${depth * 16 + 8}px` }}
          />
        )}
      </div>

      {/* Children: a sibling group owned by the treeitem above (aria-owns). */}
      {showChildGroup && (
        // A hidden parent dims its whole subtree, as it did when the group was
        // nested inside the (dimmed) treeitem.
        <div role="group" id={childGroupId} className={getVisibilityClasses() || undefined}>
          {visibleChildIds
            .map((childId) => {
              const childNode = sceneGraph.nodes[childId];
              if (!childNode) return null;
              return (
                <SceneNode
                  key={childId}
                  node={childNode}
                  depth={depth + 1}
                  onContextMenu={onContextMenu}
                  editingEntityId={editingEntityId}
                  onEditComplete={onEditComplete}
                  isDragging={isDragging}
                  draggedEntityId={draggedEntityId}
                  invalidTargetIds={invalidTargetIds}
                  dropTarget={dropTarget}
                  onDragStart={onDragStart}
                  onDragEnd={onDragEnd}
                  onDragOver={onDragOver}
                  onDrop={onDrop}
                  filterTerm={filterTerm}
                  matchingIds={matchingIds}
                  visibleIds={visibleIds}
                  focusedEntityId={focusedEntityId}
                  onToggleExpand={onToggleExpand}
                  expandedIds={expandedIds}
                  rovingActiveId={rovingActiveId}
                  onRowFocus={onRowFocus}
                />
              );
            })}
        </div>
      )}
    </Fragment>
  );
}
