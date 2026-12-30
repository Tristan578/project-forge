/**
 * Scene graph slice - manages scene hierarchy, visibility, and entity CRUD operations.
 *
 * Supports incremental updates (addNode / removeNode / updateNode) to avoid the
 * O(N) full-rebuild cost that the legacy updateSceneGraph action incurs. Full
 * rebuild is kept as setFullGraph for scene load / new-scene resets.
 */

import { StateCreator } from 'zustand';
import type { SceneGraph, SceneNode, EntityType, TerrainDataState, CompletionMode } from './types';
import { validateCompletionMode } from '@/lib/playMode/completionMode';
import { takeStagedSceneCompletionMode } from '@/lib/scenes/sceneCompletionMode';
import { invalidateSceneCache } from '@/lib/ai/cachedContext';

/**
 * Undo depth kept for completion-mode edits. The value is one short string, so
 * this is about bounding a pathological session, not memory pressure.
 */
export const COMPLETION_MODE_HISTORY_LIMIT = 100;

/**
 * Undo/redo stacks for `sceneGraph.completionMode`. Each entry is a whole
 * previous value, `undefined` included — undoing back to "no mode set" must
 * restore the legacy absence, not an explicit `win` the file never had.
 */
export interface CompletionModeHistory {
  past: Array<CompletionMode | undefined>;
  future: Array<CompletionMode | undefined>;
}

/** Outcome of `setCompletionMode`. `error` is the shared validator's text. */
export type SetCompletionModeResult =
  | { ok: true; mode: CompletionMode; changed: boolean }
  | { ok: false; error: string };

/** A history with no steps in either direction; also what a scene boundary resets to. */
export function emptyCompletionModeHistory(): CompletionModeHistory {
  return { past: [], future: [] };
}

/**
 * The completion-mode half of the `SCENE_LOADED` boundary (#9998): the
 * incoming scene's mode, taken from the staging `dispatchSceneLoad`/`newScene`
 * wrote, and a fresh history. Nothing staged means a legacy scene, i.e.
 * `undefined` (`win`). Take-once: calling this consumes the staging.
 *
 * One function so that the event handler and anything standing in for the
 * engine in a test apply the SAME rule, instead of a test restating it.
 * @param sceneGraph The graph as it stands when the boundary is crossed.
 * @returns The two store fields the boundary sets.
 */
export function completionModeAtSceneBoundary(
  sceneGraph: SceneGraph,
): { sceneGraph: SceneGraph; completionModeHistory: CompletionModeHistory } {
  return {
    sceneGraph: { ...sceneGraph, completionMode: takeStagedSceneCompletionMode() },
    completionModeHistory: emptyCompletionModeHistory(),
  };
}

/** Partial node properties that may be changed in-place. */
export interface SceneNodeChanges {
  name?: string;
  parentId?: string | null;
  children?: string[];
  visible?: boolean;
  components?: string[];
}

export interface SceneGraphSlice {
  // State
  sceneGraph: SceneGraph;
  /** Total number of nodes in the scene graph. Kept in sync for O(1) selector access. */
  nodeCount: number;

  // Actions
  /** Replace the entire graph (used on scene load / new scene). O(N). */
  setFullGraph: (graph: SceneGraph) => void;
  /** @deprecated Use setFullGraph for full replacement. Kept for backward compatibility. */
  updateSceneGraph: (graph: SceneGraph) => void;

  // Incremental operations — O(1) per call
  /** Insert a new node. Attaches to parent's children list and, if root, to rootIds. */
  addNode: (node: SceneNode) => void;
  /** Remove an existing node. Detaches from parent and rootIds. */
  removeNode: (entityId: string) => void;
  /** Patch specific properties on an existing node without rebuilding the graph. */
  updateNode: (entityId: string, changes: SceneNodeChanges) => void;

  toggleVisibility: (entityId: string) => void;
  renameEntity: (entityId: string, newName: string) => void;
  /**
   * Spawn a new entity. Returns the new entity's id **synchronously** so callers
   * can immediately target it (transform/material/physics/reparent) without
   * waiting for the async SELECTION_CHANGED round-trip. Returns `undefined` when
   * no entity was spawned: an entity type the engine does not spawn (see
   * `SPAWNABLE_ENTITY_TYPES`), or when the engine isn't loaded yet
   * (`dispatchCommand` is null). Callers MUST guard on the result. Do NOT read `primaryId` after calling this — it is not updated
   * until the engine emits SELECTION_CHANGED.
   *
   * `position` is the optional world-space `[x, y, z]` the entity spawns at. It is
   * forwarded only when supplied — the engine reads it as `Option<[f32; 3]>` and
   * applies its own default placement when the key is absent. Terrain ignores it:
   * that type routes to `spawnTerrain`, whose placement comes from the terrain data.
   */
  spawnEntity: (
    type: EntityType,
    name?: string,
    position?: [number, number, number]
  ) => string | undefined;
  deleteSelectedEntities: () => void;
  /**
   * Empty the open scene: its objects, light, sky, fog, effects and controls. Unlike `newScene`
   * it stays the open scene, and Undo brings it all back. `false`: the engine did not do it.
   */
  clearScene: () => boolean;
  duplicateSelectedEntity: () => void;
  reparentEntity: (
    entityId: string,
    newParentId: string | null,
    insertIndex?: number
  ) => void;

  /**
   * Undo/redo stacks for the completion mode. Reset at every scene boundary
   * (the `SCENE_LOADED` handler), because a previous scene's mode is not a
   * step anyone can meaningfully undo back to in this one.
   */
  completionModeHistory: CompletionModeHistory;
  /**
   * Set the scene's completion mode (idea.FR-1.OP-04, #9998).
   *
   * The ONE write path for both the manual picker and the `set_completion_mode`
   * chat tool, so validation and error text are identical by construction:
   * `mode` is `unknown` on purpose and goes through `validateCompletionMode`
   * here, not in either caller. A change is recorded for
   * `undoCompletionMode`, marks the scene modified (so the periodic export
   * persists it) and invalidates the AI's cached scene context.
   *
   * The engine's Ctrl+Z stack (`UndoableAction`) only holds what the engine
   * owns; this value is frontend-only, so it carries its own history — the
   * same arrangement the music arrangement store uses (#10058).
   */
  setCompletionMode: (mode: unknown) => SetCompletionModeResult;
  /** Step back one completion-mode edit. Returns false when there is none. */
  undoCompletionMode: () => boolean;
  /** Re-apply the edit the last `undoCompletionMode` reverted. Returns false when there is none. */
  redoCompletionMode: () => boolean;
  /**
   * Adopt a mode read from persisted project data as the starting point: no
   * undo step, and not an unsaved edit. The caller has already validated it
   * (`readCompletionModeFromSceneData`). Used by the editor page's cold open,
   * whose `loadScene` defers before the engine exists and so never reaches the
   * `SCENE_LOADED` handoff — the same guarantee it gives the music arrangement.
   */
  hydrateCompletionMode: (mode: CompletionMode | undefined) => void;
}

/**
 * Entity types the engine's `apply_spawn_requests` actually spawns in response
 * to a `spawn_entity` command. Every other `EntityType` (sprite, gltf, csg,
 * procedural, empty, icosphere, terrain) is created through a different
 * pipeline and is silently dropped by that system, so dispatching a
 * `spawn_entity` for one and returning a generated id would yield a phantom
 * reference. Kept in sync with the spawn arms in
 * `engine/src/core/entity_factory.rs`. Enforced by
 * `__tests__/sceneGraphSlice.spawnableParity.test.ts`, which fails the build on
 * any desync — update both sides together.
 */
export const SPAWNABLE_ENTITY_TYPES: ReadonlySet<EntityType> = new Set<EntityType>([
  'cube',
  'sphere',
  'plane',
  'cylinder',
  'cone',
  'torus',
  'capsule',
  'point_light',
  'directional_light',
  'spot_light',
]);

// Internal dispatcher reference
let dispatchCommand: ((command: string, payload: unknown) => void) | null = null;

export function setSceneGraphDispatcher(dispatcher: (command: string, payload: unknown) => void): void {
  dispatchCommand = dispatcher;
}

export const createSceneGraphSlice: StateCreator<
  SceneGraphSlice & {
    selectedIds: Set<string>;
    primaryId: string | null;
    primaryName: string | null;
    primaryTransform: unknown | null;
    spawnTerrain: (
      terrainData?: Partial<TerrainDataState>,
      name?: string,
    ) => string | undefined;
    /** Owned by sceneSlice; a completion-mode edit is an unsaved scene edit. */
    sceneModified?: boolean;
  },
  [],
  [],
  SceneGraphSlice
> = (set, get) => ({
  // Initial state
  sceneGraph: { nodes: {}, rootIds: [] },
  nodeCount: 0,
  completionModeHistory: emptyCompletionModeHistory(),

  // ---------------------------------------------------------------------------
  // Full graph operations
  // ---------------------------------------------------------------------------

  setFullGraph: (graph) => {
    // `completionMode` (#9901) is frontend-only: the engine's SceneGraphData
    // has no such field, so every engine-driven rebuild (the
    // SCENE_GRAPH_UPDATE handler in transformEvents.ts — the only production
    // caller of this action) hands back a payload with the key entirely
    // absent. Falling back to the previous value keeps an already-authored
    // mode alive across an INCREMENTAL rebuild of the same scene, instead of
    // silently reverting it to the `win` default on the next entity change.
    //
    // This fallback must never be the thing that decides a scene BOUNDARY,
    // because it cannot tell "same scene, engine rebuilt the graph" apart
    // from "different scene just replaced this one" — both arrive as the
    // identical shape (no `completionMode` key). That distinction is made
    // one layer up: the SCENE_LOADED handler in transformEvents.ts (the
    // load_scene / new_scene boundary, emitted before the engine's first
    // SCENE_GRAPH_UPDATE for the incoming scene) clears
    // `sceneGraph.completionMode` explicitly, so `get().sceneGraph
    // .completionMode` already reads `undefined` by the time this runs for
    // the new scene. A genuine scene load that means to SET a mode still
    // wins here too — pass `completionMode` explicitly on `graph` — that
    // write path is the persistence migration tracked as a child of #9901.
    const completionMode = graph.completionMode ?? get().sceneGraph.completionMode;
    set({ sceneGraph: { ...graph, completionMode }, nodeCount: Object.keys(graph.nodes).length });
  },

  updateSceneGraph: (graph) => {
    const completionMode = graph.completionMode ?? get().sceneGraph.completionMode;
    set({ sceneGraph: { ...graph, completionMode }, nodeCount: Object.keys(graph.nodes).length });
  },

  // ---------------------------------------------------------------------------
  // Incremental operations
  // ---------------------------------------------------------------------------

  addNode: (node) => {
    const { sceneGraph } = get();
    const newNodes = { ...sceneGraph.nodes, [node.entityId]: node };

    // Attach to parent's children list if the parent exists
    if (node.parentId !== null && newNodes[node.parentId]) {
      const parent = newNodes[node.parentId];
      if (!parent.children.includes(node.entityId)) {
        newNodes[node.parentId] = {
          ...parent,
          children: [...parent.children, node.entityId],
        };
      }
    }

    // Append to rootIds if this is a root-level entity
    const newRootIds =
      node.parentId === null && !sceneGraph.rootIds.includes(node.entityId)
        ? [...sceneGraph.rootIds, node.entityId]
        : sceneGraph.rootIds;

    set({
      sceneGraph: { nodes: newNodes, rootIds: newRootIds, completionMode: sceneGraph.completionMode },
      nodeCount: Object.keys(newNodes).length,
    });
  },

  removeNode: (entityId) => {
    const { sceneGraph } = get();
    if (!sceneGraph.nodes[entityId]) return;

    const removedNode = sceneGraph.nodes[entityId];
    const newNodes = { ...sceneGraph.nodes };
    delete newNodes[entityId];

    // Detach from parent's children list
    if (removedNode.parentId !== null && newNodes[removedNode.parentId]) {
      const parent = newNodes[removedNode.parentId];
      newNodes[removedNode.parentId] = {
        ...parent,
        children: parent.children.filter((id) => id !== entityId),
      };
    }

    // Remove from rootIds if present
    const newRootIds = sceneGraph.rootIds.filter((id) => id !== entityId);

    set({
      sceneGraph: { nodes: newNodes, rootIds: newRootIds, completionMode: sceneGraph.completionMode },
      nodeCount: Object.keys(newNodes).length,
    });
  },

  updateNode: (entityId, changes) => {
    const { sceneGraph } = get();
    const node = sceneGraph.nodes[entityId];
    if (!node) return;

    const newNodes = {
      ...sceneGraph.nodes,
      [entityId]: { ...node, ...changes },
    };

    // Handle parentId change — re-attach in the graph
    if (changes.parentId !== undefined && changes.parentId !== node.parentId) {
      // Remove from old parent
      if (node.parentId !== null && newNodes[node.parentId]) {
        const oldParent = newNodes[node.parentId];
        newNodes[node.parentId] = {
          ...oldParent,
          children: oldParent.children.filter((id) => id !== entityId),
        };
      }

      // Attach to new parent
      if (changes.parentId !== null && newNodes[changes.parentId]) {
        const newParent = newNodes[changes.parentId];
        if (!newParent.children.includes(entityId)) {
          newNodes[changes.parentId] = {
            ...newParent,
            children: [...newParent.children, entityId],
          };
        }
      }
    }

    // Update rootIds if parentId changed
    let newRootIds = sceneGraph.rootIds;
    if (changes.parentId !== undefined && changes.parentId !== node.parentId) {
      if (changes.parentId === null) {
        // Became root
        if (!newRootIds.includes(entityId)) {
          newRootIds = [...newRootIds, entityId];
        }
      } else {
        // No longer root
        newRootIds = newRootIds.filter((id) => id !== entityId);
      }
    }

    set({ sceneGraph: { nodes: newNodes, rootIds: newRootIds, completionMode: sceneGraph.completionMode } });
  },

  // ---------------------------------------------------------------------------
  // Existing higher-level actions (dispatch to Rust + optimistic local update)
  // ---------------------------------------------------------------------------

  toggleVisibility: (entityId) => {
    const state = get();
    const node = state.sceneGraph.nodes[entityId];
    if (!node) return;

    const newVisible = !node.visible;

    // Optimistic update via the new incremental path
    get().updateNode(entityId, { visible: newVisible });

    if (dispatchCommand) {
      dispatchCommand('set_visibility', { entityId, visible: newVisible });
    }
  },

  renameEntity: (entityId, newName) => {
    const state = get();
    const node = state.sceneGraph.nodes[entityId];
    if (node) {
      // Optimistic update via the new incremental path
      get().updateNode(entityId, { name: newName });

      // Also keep primaryName in sync when this is the selected entity
      if (state.primaryId === entityId) {
        set({ primaryName: newName });
      }
    }

    if (dispatchCommand) {
      dispatchCommand('rename_entity', { entityId, name: newName });
    }
  },

  spawnEntity: (type, name, position) => {
    if (type === 'terrain') {
      // Terrain goes through the separate `spawn_terrain` engine pipeline, but
      // it now honors a caller-supplied id just like `spawn_entity` does, so
      // forward the id instead of swallowing it. `name` must be forwarded too —
      // it is a real parameter of the engine's `spawn_terrain` payload, and
      // dropping it here silently renamed every caller's terrain to the
      // engine's auto-generated "Terrain (n)".
      return get().spawnTerrain(undefined, name);
    }
    // The engine's `apply_spawn_requests` only spawns the primitive mesh/light
    // types in SPAWNABLE_ENTITY_TYPES via the spawn_entity command. Every other
    // EntityType (sprite, gltf, csg, procedural, empty, icosphere) is created
    // through a different pipeline and hits a `continue` arm there — the command
    // is silently dropped and no entity is created. Returning a generated id for
    // one of those would be a phantom reference that follow-up commands target
    // in vain, so return undefined and let the caller's `if (!entityId)` guard
    // surface a real failure instead of dispatching against a missing entity.
    if (!SPAWNABLE_ENTITY_TYPES.has(type)) {
      return undefined;
    }
    // Generate the id client-side and pass it to the engine, which overrides
    // the spawned entity's EntityId to match. This lets the caller reference
    // the entity synchronously — `primaryId` is only set later by the async
    // SELECTION_CHANGED event, so reading it right after spawn is stale.
    //
    // Only return the id when we actually dispatched the command. When the
    // engine isn't loaded yet `dispatchCommand` is null — returning a fresh id
    // there would be a phantom reference (no entity was created), defeating
    // every caller's `if (!entityId)` guard. Return undefined so callers treat
    // it as a real failure, matching the pre-fix `void` contract.
    if (dispatchCommand) {
      const id = crypto.randomUUID();
      // Spread `position` in only when the caller gave one. The engine reads it as
      // `Option<[f32; 3]>`, so an absent key means "use the engine's default
      // placement" — a key present with an undefined value is not the same thing.
      dispatchCommand('spawn_entity', {
        entityType: type,
        name,
        id,
        ...(position ? { position } : {}),
      });
      return id;
    }
    return undefined;
  },

  deleteSelectedEntities: () => {
    const state = get();
    const entityIds = Array.from(state.selectedIds);

    if (entityIds.length === 0) return;

    // Do NOT clear selection optimistically here. The WASM engine emits
    // SELECTION_CHANGED (with empty selection) after each entity is confirmed
    // deleted. If deletion fails (invalid entity, undeletable, engine panic)
    // the selection and scene graph remain intact — no ghost state.
    if (dispatchCommand) {
      dispatchCommand('delete_entities', { entityIds });
    }
  },

  clearScene: () => {
    if (!dispatchCommand) return false;
    const answer = dispatchCommand('clear_scene', {}) as unknown as { success: boolean } | undefined;
    return answer?.success !== false;
  },

  duplicateSelectedEntity: () => {
    const state = get();

    if (!state.primaryId) return;

    if (dispatchCommand) {
      dispatchCommand('duplicate_entity', { entityId: state.primaryId });
    }
  },

  reparentEntity: (entityId, newParentId, insertIndex) => {
    if (dispatchCommand) {
      dispatchCommand('reparent_entity', {
        entityId,
        newParentId,
        insertIndex,
      });
    }
  },

  // ---------------------------------------------------------------------------
  // Completion mode (idea.FR-1.OP-04, #9998) — frontend-only, no dispatch.
  // ---------------------------------------------------------------------------

  setCompletionMode: (mode) => {
    const validation = validateCompletionMode(mode);
    if (!validation.ok) return validation;
    const { sceneGraph, completionModeHistory } = get();
    const previous = sceneGraph.completionMode;
    // `undefined -> 'win'` IS a change: both play the same, but only one of
    // them writes the key to the saved file, and the creator asked for it.
    if (previous === validation.mode) return { ok: true, mode: validation.mode, changed: false };
    set({
      sceneGraph: { ...sceneGraph, completionMode: validation.mode },
      completionModeHistory: {
        past: [...completionModeHistory.past, previous].slice(-COMPLETION_MODE_HISTORY_LIMIT),
        future: [],
      },
      sceneModified: true,
    });
    // The AI's scene context states the mode; a cached copy would contradict
    // the choice that was just made.
    invalidateSceneCache();
    return { ok: true, mode: validation.mode, changed: true };
  },

  undoCompletionMode: () => {
    const { sceneGraph, completionModeHistory } = get();
    const { past, future } = completionModeHistory;
    if (past.length === 0) return false;
    set({
      sceneGraph: { ...sceneGraph, completionMode: past[past.length - 1] },
      completionModeHistory: { past: past.slice(0, -1), future: [sceneGraph.completionMode, ...future] },
      sceneModified: true,
    });
    invalidateSceneCache();
    return true;
  },

  redoCompletionMode: () => {
    const { sceneGraph, completionModeHistory } = get();
    const { past, future } = completionModeHistory;
    if (future.length === 0) return false;
    set({
      sceneGraph: { ...sceneGraph, completionMode: future[0] },
      completionModeHistory: { past: [...past, sceneGraph.completionMode], future: future.slice(1) },
      sceneModified: true,
    });
    invalidateSceneCache();
    return true;
  },

  hydrateCompletionMode: (mode) => {
    set({
      sceneModified: false,
      sceneGraph: { ...get().sceneGraph, completionMode: mode },
      completionModeHistory: emptyCompletionModeHistory(),
    });
    invalidateSceneCache();
  },
});
