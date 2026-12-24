/**
 * Sprite slice - manages 2D sprites, tilemaps, sprite animations, and sorting layers.
 */

import { newSpriteSize } from '@/lib/sprite/builtinSprites';
import { StateCreator } from 'zustand';
import type { CommandResponse } from '@/hooks/useEngine';
import { buildSetSpriteDataPayload } from '@/lib/sprite/sprite2dPayload';
import type { ProjectType, SpriteData, Camera2dData, SortingLayerData, Grid2dSettings, SpriteSheetData, SpriteAnimatorData, AnimationStateMachineData, TilesetData, TilemapData, CollisionShape } from './types';
import { applyCollisionShapeToLayers } from '@/lib/tilemap/collisionShapes';

export interface SpriteSlice {
  projectType: ProjectType;
  sprites: Record<string, SpriteData>;
  camera2dData: Camera2dData | null;
  sortingLayers: SortingLayerData[];
  grid2d: Grid2dSettings;
  spriteSheets: Record<string, SpriteSheetData>;
  spriteAnimators: Record<string, SpriteAnimatorData>;
  animationStateMachines: Record<string, AnimationStateMachineData>;
  tilesets: Record<string, TilesetData>;
  tilemaps: Record<string, TilemapData>;
  activeTilesetId: string | null;
  tilemapActiveTool: 'paint' | 'erase' | 'fill' | 'rectangle' | 'picker' | null;
  tilemapActiveLayerIndex: number | null;

  setProjectType: (type: ProjectType) => void;
  /**
   * State-only mirror of the engine's `ProjectType` resource, written by the
   * `PROJECT_TYPE_CHANGED` handler (#10227). The engine emits that event for
   * every type request it processes — the `set_project_type` command and the
   * one `load_scene` queues from the scene file's `metadata.projectType` — so
   * this is how a reopened or published 2D project switches the store to 2D
   * without an AI turn. `setProjectType` would echo `set_project_type` back at
   * the engine that just reported it.
   */
  applyProjectTypeFromEngine: (type: ProjectType) => void;
  setSpriteData: (entityId: string, data: SpriteData) => void;
  /**
   * State-only mirror of what the engine reports. `null` means the entity has no
   * sprite (`emit_sprite_changed` passes an `Option<&SpriteData>` straight from
   * the query), so the entry is dropped rather than written as a default sprite.
   * `setSpriteData` would echo a full-replace `set_sprite_data` back at the
   * engine that just described the sprite.
   */
  applySpriteFromEngine: (entityId: string, data: SpriteData | null) => void;
  removeSpriteData: (entityId: string) => void;
  setCamera2dData: (data: Camera2dData) => void;
  /** State-only mirror; `setCamera2dData` echoes `update_camera_2d`. */
  applyCamera2dFromEngine: (data: Camera2dData) => void;
  setSortingLayers: (layers: SortingLayerData[]) => void;
  addSortingLayer: (name: string) => void;
  removeSortingLayer: (name: string) => void;
  toggleLayerVisibility: (name: string) => void;
  setGrid2d: (settings: Partial<Grid2dSettings>) => void;
  setSpriteSheet: (entityId: string, data: SpriteSheetData) => void;
  removeSpriteSheet: (entityId: string) => void;
  setSpriteAnimator: (entityId: string, data: SpriteAnimatorData) => void;
  removeSpriteAnimator: (entityId: string) => void;
  setAnimationStateMachine: (entityId: string, data: AnimationStateMachineData) => void;
  removeAnimationStateMachine: (entityId: string) => void;
  setTileset: (assetId: string, data: TilesetData) => void;
  removeTileset: (assetId: string) => void;
  setTilemapData: (entityId: string, data: TilemapData) => void;
  /**
   * Request an authored shape change. The mirror updates only when the engine
   * emits TILEMAP_CHANGED.
   * @param entityId Existing mirrored tilemap entity.
   * @param layerIndex Zero-based integer layer index.
   * @param x Zero-based integer tile column.
   * @param y Zero-based integer tile row.
   * @param shape Supported stored silhouette; this does not enable runtime physics.
   * @returns 'queued' when the engine acknowledges the request, before application.
   * @throws If the target or shape is invalid, or the engine is unavailable or rejects the request.
   */
  setTileCollisionShape: (entityId: string, layerIndex: number, x: number, y: number, shape: CollisionShape) => 'queued';
  /**
   * State-only mirror of what the engine reports. `null` means the entity has
   * no tilemap (the engine's `Option<&TilemapData>` is `None`), so the entry is
   * dropped rather than written as an empty map. Both dispatching siblings
   * (`setTilemapData` / `removeTilemapData`) would echo a command back at the
   * engine, and `set_tilemap_data` is a full replace — an echo built from a
   * stale store copy erases every tile the engine just reported.
   */
  applyTilemapFromEngine: (entityId: string, data: TilemapData | null) => void;
  removeTilemapData: (entityId: string) => void;
  setActiveTileset: (assetId: string | null) => void;
  /**
   * Create a sprite and answer with its id, so the caller can address it in the
   * next command. `undefined` when no engine is connected or it refuses.
   * Without a `size` the sprite is as large as one thing of the scene should be
   * at the current 2D zoom (`newSpriteSize`).
   */
  spawnSprite: (opts?: { name?: string | undefined; textureAssetId?: string | undefined; position?: [number, number] | [number, number, number] | undefined; sortingLayer?: string | undefined; sortingOrder?: number | undefined; size?: [number, number] | undefined }) => string | undefined;
  setTilemapActiveTool: (tool: 'paint' | 'erase' | 'fill' | 'rectangle' | 'picker' | null) => void;
  setTilemapActiveLayerIndex: (index: number | null) => void;
}

type SpriteDispatcher = (command: string, payload: unknown) => CommandResponse | void;
let dispatchCommand: SpriteDispatcher | null = null;

/**
 * Connect sprite actions to the engine transport, or detach it during teardown.
 * @param dispatcher Command transport, or null when the engine is unavailable.
 * Every dispatched action, collision-shape edits included, treats an explicit
 * `success: false` as the only rejection and a void/undefined response as
 * accepted — consistent with editorStore.ts's dispatcher contract and the
 * `setTileCollisionShape` implementation below. Only engine events confirm edits.
 * @returns Nothing; replaces the active transport for this slice.
 */
export function setSpriteDispatcher(dispatcher: SpriteDispatcher | null): void {
  dispatchCommand = dispatcher;
}

export const createSpriteSlice: StateCreator<SpriteSlice, [], [], SpriteSlice> = (set, get) => ({
  projectType: '3d',
  sprites: {},
  camera2dData: null,
  sortingLayers: [
    { name: 'Background', order: 0, visible: true },
    { name: 'Default', order: 1, visible: true },
    { name: 'Foreground', order: 2, visible: true },
    { name: 'UI', order: 3, visible: true },
  ],
  grid2d: { enabled: false, size: 32, color: '#ffffff', opacity: 0.2, snapToGrid: false },
  spriteSheets: {},
  spriteAnimators: {},
  animationStateMachines: {},
  tilesets: {},
  tilemaps: {},
  activeTilesetId: null,
  tilemapActiveTool: null,
  tilemapActiveLayerIndex: null,

  setProjectType: (type) => {
    set({ projectType: type });
    if (dispatchCommand) dispatchCommand('set_project_type', { projectType: type });
  },
  applyProjectTypeFromEngine: (type) => {
    set({ projectType: type });
  },
  setSpriteData: (entityId, data) => {
    set(state => ({ sprites: { ...state.sprites, [entityId]: data } }));
    // Spreading the store shape here sent `anchor: 'top_left'`, which the engine's
    // anchor match does not recognize and silently coerces to `Center`
    // (`bridge/sprite.rs`) — so all eight non-centre anchors were discarded while
    // the optimistic write above kept the inspector looking correct.
    if (dispatchCommand) {
      dispatchCommand('set_sprite_data', buildSetSpriteDataPayload(entityId, data));
    }
  },
  applySpriteFromEngine: (entityId, data) => {
    set(state => {
      if (data === null) {
        const { [entityId]: _, ...rest } = state.sprites;
        return { sprites: rest };
      }
      return { sprites: { ...state.sprites, [entityId]: data } };
    });
  },
  removeSpriteData: (entityId) => {
    set(state => {
      const { [entityId]: _, ...rest } = state.sprites;
      return { sprites: rest };
    });
    if (dispatchCommand) dispatchCommand('remove_sprite', { entityId });
  },
  setCamera2dData: (data) => {
    set({ camera2dData: data });
    if (dispatchCommand) dispatchCommand('update_camera_2d', data);
  },
  applyCamera2dFromEngine: (data) => set({ camera2dData: data }),
  setSortingLayers: (layers) => set({ sortingLayers: layers }),
  addSortingLayer: (name) => {
    const state = get();
    const maxOrder = state.sortingLayers.reduce((m, l) => l.order > m ? l.order : m, -1);
    set({ sortingLayers: [...state.sortingLayers, { name, order: maxOrder + 1, visible: true }] });
  },
  removeSortingLayer: (name) => {
    const state = get();
    set({ sortingLayers: state.sortingLayers.filter(l => l.name !== name) });
  },
  toggleLayerVisibility: (name) => {
    const state = get();
    set({ sortingLayers: state.sortingLayers.map(l => l.name === name ? { ...l, visible: !l.visible } : l) });
  },
  setGrid2d: (settings) => {
    const state = get();
    set({ grid2d: { ...state.grid2d, ...settings } });
  },
  setSpriteSheet: (entityId, data) => {
    set(state => ({ spriteSheets: { ...state.spriteSheets, [entityId]: data } }));
    if (dispatchCommand) dispatchCommand('set_sprite_sheet', { entityId, ...data });
  },
  removeSpriteSheet: (entityId) => {
    set(state => {
      const { [entityId]: _, ...rest } = state.spriteSheets;
      return { spriteSheets: rest };
    });
    if (dispatchCommand) dispatchCommand('remove_sprite_sheet', { entityId });
  },
  setSpriteAnimator: (entityId, data) => {
    set(state => ({ spriteAnimators: { ...state.spriteAnimators, [entityId]: data } }));
    if (dispatchCommand) dispatchCommand('set_sprite_animator', { entityId, ...data });
  },
  removeSpriteAnimator: (entityId) => {
    set(state => {
      const { [entityId]: _, ...rest } = state.spriteAnimators;
      return { spriteAnimators: rest };
    });
    if (dispatchCommand) dispatchCommand('remove_sprite_animator', { entityId });
  },
  setAnimationStateMachine: (entityId, data) => {
    set(state => ({ animationStateMachines: { ...state.animationStateMachines, [entityId]: data } }));
    if (dispatchCommand) dispatchCommand('set_animation_state_machine', { entityId, ...data });
  },
  removeAnimationStateMachine: (entityId) => {
    set(state => {
      const { [entityId]: _, ...rest } = state.animationStateMachines;
      return { animationStateMachines: rest };
    });
    if (dispatchCommand) dispatchCommand('remove_animation_state_machine', { entityId });
  },
  setTileset: (assetId, data) => {
    set(state => ({ tilesets: { ...state.tilesets, [assetId]: data } }));
    if (dispatchCommand) dispatchCommand('set_tileset', { ...data, assetId });
  },
  removeTileset: (assetId) => {
    set(state => {
      const { [assetId]: _, ...rest } = state.tilesets;
      return { tilesets: rest };
    });
    if (dispatchCommand) dispatchCommand('remove_tileset', { assetId });
  },
  setTilemapData: (entityId, data) => {
    set(state => ({ tilemaps: { ...state.tilemaps, [entityId]: data } }));
    if (dispatchCommand) dispatchCommand('set_tilemap_data', { entityId, ...data });
  },
  setTileCollisionShape: (entityId, layerIndex, x, y, shape) => {
    const tilemaps = get().tilemaps;
    const tilemap = Object.hasOwn(tilemaps, entityId) ? tilemaps[entityId] : undefined;
    if (!tilemap) throw new Error('No tilemap is available for this entity.');
    const result = applyCollisionShapeToLayers(tilemap.layers, tilemap.mapSize, layerIndex, x, y, shape);
    if (result.error) throw new Error(result.error);
    // The engine decides no-ops against its current data. Comparing only the
    // mirror here would lose the second of two edits queued before its update.
    if (!dispatchCommand) throw new Error('The engine is not ready. Try again after it finishes loading.');
    const response = dispatchCommand('set_tile_collision_shape', { entityId, layer: layerIndex, x, y, shape });
    // Only an explicit `success: false` is a rejection — see the dispatcher
    // contract documented in editorStore.ts. `undefined`/`void` (every test
    // double, and any dispatcher that doesn't report per-command status) must
    // not be treated as a failure.
    if (response?.success === false) {
      throw new Error(response.error ?? 'The engine did not accept the shape change. Please try again.');
    }
    return 'queued';
  },
  applyTilemapFromEngine: (entityId, data) => {
    set(state => {
      if (data === null) {
        const { [entityId]: _, ...rest } = state.tilemaps;
        return { tilemaps: rest };
      }
      return { tilemaps: { ...state.tilemaps, [entityId]: data } };
    });
  },
  removeTilemapData: (entityId) => {
    set(state => {
      const { [entityId]: _, ...rest } = state.tilemaps;
      return { tilemaps: rest };
    });
    if (dispatchCommand) dispatchCommand('remove_tilemap_data', { entityId });
  },
  spawnSprite: (opts) => {
    if (!dispatchCommand) return undefined;
    const pos = opts?.position;
    const position3d =
      Array.isArray(pos) && pos.length === 2
        ? [pos[0], pos[1], 0]
        : Array.isArray(pos) && pos.length === 3
          ? pos
          : undefined;

    const id = crypto.randomUUID();
    const customSize = opts?.size ?? newSpriteSize(get().camera2dData?.zoom);
    const response = dispatchCommand('spawn_sprite', {
      id,
      name: opts?.name,
      textureAssetId: opts?.textureAssetId,
      position: position3d,
      customSize,
      sortingLayer: opts?.sortingLayer,
      sortingOrder: opts?.sortingOrder,
    });
    if (response && response.success === false) return undefined;
    // The engine reports a sprite's data only once it is selected. Without this
    // entry the next edit of the new sprite would start from the defaults and
    // wipe its picture and size.
    set(state => ({
      sprites: {
        ...state.sprites,
        [id]: {
          textureAssetId: opts?.textureAssetId ?? null,
          colorTint: [1, 1, 1, 1],
          flipX: false,
          flipY: false,
          customSize,
          sortingLayer: opts?.sortingLayer ?? 'Default',
          sortingOrder: opts?.sortingOrder ?? 0,
          anchor: 'center',
        },
      },
    }));
    return id;
  },
  setActiveTileset: (assetId) => set({ activeTilesetId: assetId }),
  setTilemapActiveTool: (tool) => set({ tilemapActiveTool: tool }),
  setTilemapActiveLayerIndex: (index) => set({ tilemapActiveLayerIndex: index }),
});
