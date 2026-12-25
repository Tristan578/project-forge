/**
 * Sprite slice - manages 2D sprites, tilemaps, sprite animations, and sorting layers.
 */

import { StateCreator } from 'zustand';
import type { CommandResponse } from '@/hooks/useEngine';
import { buildSetSpriteDataPayload } from '@/lib/sprite/sprite2dPayload';
import { buildSetAnimationStateMachinePayload, buildSetSpriteSheetPayload, type EntitySpriteAnimation } from '@/lib/sprite/spriteAnimationWire';
import type { ProjectType, SpriteData, Camera2dData, SortingLayerData, Grid2dSettings, SpriteSheetData, SpriteAnimatorData, AnimationStateMachineData, AnimParamData, TilesetData, TilemapData, CollisionShape, EngineMode } from './types';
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
  /**
   * Pictures of the tilesets imported in this tab, as data URLs, by tileset id. The
   * scene file does not hold them, so they are kept here when another scene is opened.
   */
  tilesetImages: Record<string, string>;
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
  /** @returns False if the engine refused the data. The store then keeps what it had. */
  setSpriteSheet: (entityId: string, data: SpriteSheetData) => boolean;
  removeSpriteSheet: (entityId: string) => void;
  /** @returns False if the engine refused the data. The store then keeps what it had. */
  setSpriteAnimator: (entityId: string, data: SpriteAnimatorData) => boolean;
  removeSpriteAnimator: (entityId: string) => void;
  /** @returns False if the engine refused the data. The store then keeps what it had. */
  setAnimationStateMachine: (entityId: string, data: AnimationStateMachineData) => boolean;
  removeAnimationStateMachine: (entityId: string) => void;
  /**
   * Set one parameter without restarting the machine, which `setAnimationStateMachine`
   * does. A trigger is a pulse: it is sent, and never kept as set.
   * @returns False if there is no machine, or the engine refused the value.
   */
  setAnimationParam: (entityId: string, name: string, param: AnimParamData) => boolean;
  /** State-only mirror of an entity the engine has restored or copied; null drops an entry. */
  applySpriteAnimationFromEngine: (entityId: string, data: EntitySpriteAnimation) => void;
  setTileset: (assetId: string, data: TilesetData) => void;
  removeTileset: (assetId: string) => void;
  setTilesetImage: (assetId: string, dataUrl: string) => void;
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
  spawnSprite: (opts?: { name?: string; textureAssetId?: string; position?: [number, number] | [number, number, number]; sortingLayer?: string; sortingOrder?: number }) => void;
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

const isRefusal = (response: CommandResponse | void | undefined): boolean => response?.success === false;

/** The parameter as authored: a trigger is never authored as set. */
const authoredParam = (param: AnimParamData): AnimParamData =>
  (param.type === 'trigger' ? { type: 'trigger', value: false } : param);

/** `record` with `value` under `id`, or without `id` when there is none. */
function withEntry<T>(record: Record<string, T>, id: string, value: T | null): Record<string, T> {
  const { [id]: _, ...rest } = record;
  return value === null ? rest : { ...rest, [id]: value };
}

/** Fields of other slices that an edit here touches. */
type SceneEditState = { sceneModified: boolean; engineMode: EngineMode };

/**
 * An edit of saved data that the engine reports with no event of its own: without this it
 * is in no recovery copy, and New Scene drops it without asking. What a script sets during
 * Play is undone by Stop, so it is not an edit.
 */
const edited = ({ engineMode }: SceneEditState): Partial<SceneEditState> =>
  (engineMode === 'edit' ? { sceneModified: true } : {});

export const createSpriteSlice: StateCreator<SpriteSlice & SceneEditState, [], [], SpriteSlice> = (set, get) => ({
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
  tilesetImages: {},
  tilemaps: {},
  activeTilesetId: null,
  tilemapActiveTool: null,
  tilemapActiveLayerIndex: null,

  setProjectType: (type) => {
    set({ ...edited(get()), projectType: type });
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
    if (dispatchCommand && isRefusal(dispatchCommand('set_sprite_sheet', buildSetSpriteSheetPayload(entityId, data)))) return false;
    set(state => ({ ...edited(state), spriteSheets: { ...state.spriteSheets, [entityId]: data } }));
    return true;
  },
  removeSpriteSheet: (entityId) => {
    set(state => {
      const { [entityId]: _, ...rest } = state.spriteSheets;
      return { ...edited(state), spriteSheets: rest };
    });
    if (dispatchCommand) dispatchCommand('remove_sprite_sheet', { entityId });
  },
  setSpriteAnimator: (entityId, data) => {
    if (dispatchCommand && isRefusal(dispatchCommand('set_sprite_animator', { entityId, ...data }))) return false;
    set(state => ({ ...edited(state), spriteAnimators: { ...state.spriteAnimators, [entityId]: data } }));
    return true;
  },
  removeSpriteAnimator: (entityId) => {
    set(state => {
      const { [entityId]: _, ...rest } = state.spriteAnimators;
      return { ...edited(state), spriteAnimators: rest };
    });
    if (dispatchCommand) dispatchCommand('remove_sprite_animator', { entityId });
  },
  setAnimationStateMachine: (entityId, data) => {
    if (dispatchCommand && isRefusal(dispatchCommand('set_animation_state_machine', buildSetAnimationStateMachinePayload(entityId, data)))) return false;
    const parameters = Object.fromEntries(
      Object.entries(data.parameters).map(([name, param]) => [name, authoredParam(param)]),
    );
    set(state => ({ ...edited(state), animationStateMachines: { ...state.animationStateMachines, [entityId]: { ...data, parameters } } }));
    return true;
  },
  removeAnimationStateMachine: (entityId) => {
    set(state => {
      const { [entityId]: _, ...rest } = state.animationStateMachines;
      return { ...edited(state), animationStateMachines: rest };
    });
    if (dispatchCommand) dispatchCommand('remove_animation_state_machine', { entityId });
  },
  setAnimationParam: (entityId, name, param) => {
    const machines = get().animationStateMachines;
    if (!Object.hasOwn(machines, entityId)) return false;
    const response = dispatchCommand ? dispatchCommand('set_animation_param', { entityId, name, param }) : undefined;
    if (isRefusal(response)) return false;
    const machine = machines[entityId];
    const parameters = { ...machine.parameters, [name]: authoredParam(param) };
    set({ ...edited(get()), animationStateMachines: { ...machines, [entityId]: { ...machine, parameters } } });
    return true;
  },
  applySpriteAnimationFromEngine: (entityId, { sheet, animator, machine }) => {
    set(state => ({
      spriteSheets: withEntry(state.spriteSheets, entityId, sheet),
      spriteAnimators: withEntry(state.spriteAnimators, entityId, animator),
      animationStateMachines: withEntry(state.animationStateMachines, entityId, machine),
    }));
  },
  setTilesetImage: (assetId, dataUrl) => {
    set(state => ({ tilesetImages: { ...state.tilesetImages, [assetId]: dataUrl } }));
  },
  setTileset: (assetId, data) => {
    set(state => ({ ...edited(state), tilesets: { ...state.tilesets, [assetId]: data } }));
    if (dispatchCommand) dispatchCommand('set_tileset', { ...data, assetId });
  },
  removeTileset: (assetId) => {
    set(state => {
      return {
        ...edited(state),
        tilesets: withEntry(state.tilesets, assetId, null),
        tilesetImages: withEntry(state.tilesetImages, assetId, null),
      };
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
    if (dispatchCommand) {
      const pos = opts?.position;
      const position3d =
        Array.isArray(pos) && pos.length === 2
          ? [pos[0], pos[1], 0]
          : Array.isArray(pos) && pos.length === 3
            ? pos
            : undefined;

      dispatchCommand('spawn_sprite', {
        name: opts?.name,
        textureAssetId: opts?.textureAssetId,
        position: position3d,
        sortingLayer: opts?.sortingLayer,
        sortingOrder: opts?.sortingOrder,
      });
    }
  },
  setActiveTileset: (assetId) => set({ activeTilesetId: assetId }),
  setTilemapActiveTool: (tool) => set({ tilemapActiveTool: tool }),
  setTilemapActiveLayerIndex: (index) => set({ tilemapActiveLayerIndex: index }),
});
