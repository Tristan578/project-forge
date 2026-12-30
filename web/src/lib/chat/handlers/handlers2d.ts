/**
 * 2D feature handlers for MCP commands.
 * Covers: sprites, sprite animation, tilemaps, 2D physics, and 2D skeletal animation.
 */

import { z } from 'zod';
import type { ToolHandler, ExecutionResult } from './types';
import { zEntityId, zVec2, parseArgs, ownEntry } from './types';
import { askAbout } from './objectTools';
import { resizeTilemap } from '@/lib/tilemap/resizeTilemap';
import { defaultPhysics2dData } from '@/lib/physics/physics2dPayload';
import { omitUndefinedValues } from '@/lib/utils/omitUndefined';
import type {
  SpriteData,
  Camera2dData,
  SortingLayerData,
  SpriteSheetData,
  SpriteAnimClip,
  SpriteAnimatorData,
  AnimationStateMachineData,
  AnimParamData,
  TilesetData,
  TilemapData,
  TilemapLayer,
  Physics2dData,
  SkeletonData2d,
  Bone2dDef,
  IkConstraint2d,
  SkeletalAnimation2d,
  BoneKeyframe2d,
  StateTransitionData,
  FrameRect,
  SliceMode,
  Grid2dSettings,
  CollisionShape,
} from '@/stores/slices/types';
import { TILE_COLLISION_SHAPES } from '@/stores/slices/types';
import { toEngineEasing2d } from '@/lib/skeleton2d/skeletalAnimationWire';
import {
  MAX_IK_BONE_CHAIN_2D,
  collectSkeleton2dWarnings,
} from '@/lib/skeleton2d/skeletonPayload';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Parse a hex color string (#RGB, #RGBA, #RRGGBB, #RRGGBBAA) into RGBA 0-1. */
function hexToRgba(hex: string): [number, number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length === 3 || clean.length === 4) {
    const r = parseInt(clean[0] + clean[0], 16) / 255;
    const g = parseInt(clean[1] + clean[1], 16) / 255;
    const b = parseInt(clean[2] + clean[2], 16) / 255;
    const a = clean.length === 4 ? parseInt(clean[3] + clean[3], 16) / 255 : 1;
    return [r, g, b, a];
  }
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const a = clean.length === 8 ? parseInt(clean.slice(6, 8), 16) / 255 : 1;
  return [r, g, b, a];
}

/** Default SpriteData for new sprites. */
function defaultSpriteData(): SpriteData {
  return {
    textureAssetId: null,
    colorTint: [1, 1, 1, 1],
    flipX: false,
    flipY: false,
    customSize: null,
    sortingLayer: 'Default',
    sortingOrder: 0,
    anchor: 'center',
  };
}

// ---------------------------------------------------------------------------
// Shared schemas
// ---------------------------------------------------------------------------

const zSpriteAnchor = z.enum([
  'center', 'top_left', 'top_center', 'top_right',
  'middle_left', 'middle_right',
  'bottom_left', 'bottom_center', 'bottom_right',
]);

const zCameraBounds = z.object({
  minX: z.number(),
  maxX: z.number(),
  minY: z.number(),
  maxY: z.number(),
});

const zSortingLayerData = z.object({
  name: z.string(),
  order: z.number(),
  visible: z.boolean().default(true),
});

const zTransitionCondition = z.union([
  z.object({ type: z.literal('always') }),
  z.object({ type: z.literal('paramBool'), name: z.string(), value: z.boolean() }),
  z.object({
    type: z.literal('paramFloat'),
    name: z.string(),
    op: z.enum(['greater', 'less', 'equal']),
    threshold: z.number(),
  }),
  z.object({ type: z.literal('paramTrigger'), name: z.string() }),
]);

const zStateTransition = z.object({
  fromState: z.string(),
  toState: z.string(),
  condition: zTransitionCondition,
  duration: z.number(),
});

const zAnimParamData = z.union([
  z.object({ type: z.literal('bool'), value: z.boolean() }),
  z.object({ type: z.literal('float'), value: z.number() }),
  z.object({ type: z.literal('trigger'), value: z.boolean() }),
]);

const zPhysics2dBodyType = z.enum(['dynamic', 'static', 'kinematic']);
const zPhysics2dColliderShape = z.enum(['box', 'circle', 'capsule', 'convex_polygon', 'edge', 'auto']);

const zPhysics2dData = z.object({
  bodyType: zPhysics2dBodyType.optional(),
  colliderShape: zPhysics2dColliderShape.optional(),
  size: zVec2.optional(),
  radius: z.number().optional(),
  vertices: z.array(zVec2).optional(),
  mass: z.number().optional(),
  friction: z.number().optional(),
  restitution: z.number().optional(),
  gravityScale: z.number().optional(),
  isSensor: z.boolean().optional(),
  lockRotation: z.boolean().optional(),
  continuousDetection: z.boolean().optional(),
  oneWayPlatform: z.boolean().optional(),
  surfaceVelocity: zVec2.optional(),
});

const FORCE_NEEDS_PLAY = 'Forces only act while the game is playing. Start Play first, or apply the force from a script.';

// ---------------------------------------------------------------------------
// Sprite Commands
// ---------------------------------------------------------------------------

// Only engine-spawnable carrier meshes for a 2D sprite. 'empty' was accepted here
// but is not spawnable (spawnEntity returns undefined for it), so create_sprite with
// entityType:'empty' was a guaranteed "Failed to get entity ID" failure for a request
// the schema claimed to accept (#8748). Keep this list a subset of SPAWNABLE_ENTITY_TYPES.
const ENTITY_TYPES_2D = ['plane', 'cube', 'sphere', 'cylinder', 'capsule'] as const;

const spriteHandlers: Record<string, ToolHandler> = {
  create_sprite: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          entityType: z.enum(ENTITY_TYPES_2D).optional(),
          name: z.string().optional(),
          position: z.tuple([z.number(), z.number(), z.number()]).optional(),
          textureAssetId: z.string().optional(),
          sortingLayer: z.string().optional(),
          sortingOrder: z.number().optional(),
        }),
        args,
      );
      if (p.error) return p.error;

      const { entityType = 'plane', name, position, textureAssetId, sortingLayer, sortingOrder } = p.data;

      const entityId = ctx.store.spawnEntity(entityType as Parameters<typeof ctx.store.spawnEntity>[0], name);
      if (!entityId) {
        return { success: false, error: 'Failed to get entity ID after spawn' };
      }

      if (position) {
        ctx.store.updateTransform(entityId, 'position', { x: position[0], y: position[1], z: position[2] });
      }

      const spriteData: SpriteData = {
        ...defaultSpriteData(),
        textureAssetId: textureAssetId ?? null,
        sortingLayer: sortingLayer ?? 'Default',
        sortingOrder: sortingOrder ?? 0,
      };
      ctx.store.setSpriteData(entityId, spriteData);

      return { success: true, result: { message: `Created sprite entity "${name ?? entityType}"`, entityId } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to create sprite' };
    }
  },

  set_sprite_texture: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(z.object({ entityId: zEntityId, textureAssetId: z.string() }), args);
      if (p.error) return p.error;
      const { entityId, textureAssetId } = p.data;
      const existing = ownEntry(ctx.store.sprites, entityId) ?? defaultSpriteData();
      ctx.store.setSpriteData(entityId, { ...existing, textureAssetId });
      return { success: true, result: { message: `Set texture on entity ${entityId}` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to set sprite texture' };
    }
  },

  set_sprite_tint: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(z.object({ entityId: zEntityId, color: z.string() }), args);
      if (p.error) return p.error;
      const { entityId, color } = p.data;
      const existing = ownEntry(ctx.store.sprites, entityId) ?? defaultSpriteData();
      const colorTint = hexToRgba(color);
      ctx.store.setSpriteData(entityId, { ...existing, colorTint });
      return { success: true, result: { message: `Set tint on entity ${entityId}` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to set sprite tint' };
    }
  },

  set_sprite_flip: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({ entityId: zEntityId, flipX: z.boolean().optional(), flipY: z.boolean().optional() }),
        args,
      );
      if (p.error) return p.error;
      const { entityId, flipX, flipY } = p.data;
      const existing = ownEntry(ctx.store.sprites, entityId) ?? defaultSpriteData();
      ctx.store.setSpriteData(entityId, {
        ...existing,
        flipX: flipX ?? existing.flipX,
        flipY: flipY ?? existing.flipY,
      });
      return { success: true, result: { message: `Set flip on entity ${entityId}` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to set sprite flip' };
    }
  },

  set_sprite_sorting: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          entityId: zEntityId,
          sortingLayer: z.string().optional(),
          sortingOrder: z.number().optional(),
        }),
        args,
      );
      if (p.error) return p.error;
      const { entityId, sortingLayer, sortingOrder } = p.data;
      const existing = ownEntry(ctx.store.sprites, entityId) ?? defaultSpriteData();
      ctx.store.setSpriteData(entityId, {
        ...existing,
        sortingLayer: sortingLayer ?? existing.sortingLayer,
        sortingOrder: sortingOrder ?? existing.sortingOrder,
      });
      return { success: true, result: { message: `Set sorting on entity ${entityId}` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to set sprite sorting' };
    }
  },

  set_sprite_anchor: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(z.object({ entityId: zEntityId, anchor: zSpriteAnchor }), args);
      if (p.error) return p.error;
      const { entityId, anchor } = p.data;
      const existing = ownEntry(ctx.store.sprites, entityId) ?? defaultSpriteData();
      ctx.store.setSpriteData(entityId, { ...existing, anchor });
      return { success: true, result: { message: `Set anchor on entity ${entityId}` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to set sprite anchor' };
    }
  },

  get_sprite: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(z.object({ entityId: zEntityId }), args);
      if (p.error) return p.error;
      const { entityId } = p.data;
      const data = ownEntry(ctx.store.sprites, entityId);
      if (!data) {
        return { success: false, error: `No sprite data for entity ${entityId}` };
      }
      return { success: true, result: data };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to get sprite' };
    }
  },
};

// ---------------------------------------------------------------------------
// Project / Camera Commands
// ---------------------------------------------------------------------------

const project2dHandlers: Record<string, ToolHandler> = {
  set_project_type: async (args, ctx): Promise<ExecutionResult> => {
    try {
      // `projectType` is the manifest's spelling, which MCP clients and the chat agent send (#10357).
      const p = parseArgs(z.object({ projectType: z.enum(['2d', '3d']) }), args);
      if (p.error) return p.error;
      ctx.store.setProjectType(p.data.projectType);
      return { success: true, result: { message: `Project type set to ${p.data.projectType}` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to set project type' };
    }
  },

  set_camera_2d: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          zoom: z.number().optional(),
          pixelPerfect: z.boolean().optional(),
          bounds: zCameraBounds.nullable().optional(),
        }),
        args,
      );
      if (p.error) return p.error;
      const { zoom, pixelPerfect, bounds } = p.data;
      const existing: Camera2dData = ctx.store.camera2dData ?? { zoom: 1, pixelPerfect: false, bounds: null };
      ctx.store.setCamera2dData({
        zoom: zoom ?? existing.zoom,
        pixelPerfect: pixelPerfect ?? existing.pixelPerfect,
        bounds: bounds !== undefined ? bounds : existing.bounds,
      });
      return { success: true, result: { message: 'Camera 2D updated' } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to set 2D camera' };
    }
  },

  set_sorting_layers: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(z.object({ layers: z.array(zSortingLayerData) }), args);
      if (p.error) return p.error;
      const layers: SortingLayerData[] = p.data.layers;
      ctx.store.setSortingLayers(layers);
      return { success: true, result: { message: `Set ${layers.length} sorting layers` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to set sorting layers' };
    }
  },

  set_grid_2d: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          enabled: z.boolean().optional(),
          size: z.number().optional(),
          snapToGrid: z.boolean().optional(),
        }),
        args,
      );
      if (p.error) return p.error;
      // omitUndefinedValues (not `p.data` directly): `setGrid2d` merges this
      // object over the existing settings via `{ ...state.grid2d, ...settings }`,
      // so an explicit `undefined` key here would overwrite a real value
      // instead of preserving it — the omitted-vs-undefined distinction is
      // real for THIS object, unlike most optional fields in this codebase.
      const settings: Partial<Grid2dSettings> = omitUndefinedValues(p.data);
      ctx.store.setGrid2d(settings);
      return { success: true, result: { message: 'Grid 2D settings updated' } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to set 2D grid' };
    }
  },
};

// ---------------------------------------------------------------------------
// Sprite Animation Commands
// ---------------------------------------------------------------------------

function buildGridFrames(columns: number, rows: number, tileSize: [number, number]): FrameRect[] {
  const frames: FrameRect[] = [];
  let index = 0;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      frames.push({
        index,
        x: col * tileSize[0],
        y: row * tileSize[1],
        width: tileSize[0],
        height: tileSize[1],
      });
      index++;
    }
  }
  return frames;
}

const zGridSliceMode = z.object({
  type: z.literal('grid'),
  columns: z.number().int().positive().optional(),
  rows: z.number().int().positive().optional(),
  tileSize: zVec2.optional(),
});

const zManualSliceMode = z.object({ type: z.literal('manual') });

const zClipInput = z.object({
  name: z.string(),
  frames: z.array(z.number().int().nonnegative()),
  fps: z.number().optional(),
  looping: z.boolean().optional(),
});

const spriteAnimHandlers: Record<string, ToolHandler> = {
  slice_sprite_sheet: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          entityId: zEntityId,
          assetId: z.string(),
          sliceMode: z.union([zGridSliceMode, zManualSliceMode]).optional(),
          clips: z.array(zClipInput).optional(),
        }),
        args,
      );
      if (p.error) return p.error;

      const { entityId, assetId, sliceMode: sliceModeArg, clips: clipsArg } = p.data;

      let sliceMode: SliceMode;
      let frames: FrameRect[];

      if (sliceModeArg?.type === 'grid') {
        const columns = sliceModeArg.columns ?? 1;
        const rows = sliceModeArg.rows ?? 1;
        const tileSize: [number, number] = sliceModeArg.tileSize ?? [32, 32];
        sliceMode = { type: 'grid', columns, rows, tileSize, padding: [0, 0], offset: [0, 0] };
        frames = buildGridFrames(columns, rows, tileSize);
      } else {
        sliceMode = { type: 'manual', regions: [] };
        frames = [];
      }

      // Clip names are creator data. A normal object treats an own
      // `__proto__` clip name as a prototype setter and silently drops it.
      const clips: Record<string, SpriteAnimClip> = Object.create(null) as Record<string, SpriteAnimClip>;
      if (clipsArg) {
        for (const clip of clipsArg) {
          const fps = clip.fps ?? 12;
          clips[clip.name] = {
            name: clip.name,
            frames: clip.frames,
            frameDurations: { type: 'uniform', duration: 1 / fps },
            looping: clip.looping ?? true,
            pingPong: false,
          };
        }
      }

      const data: SpriteSheetData = { assetId, sliceMode, frames, clips };
      ctx.store.setSpriteSheet(entityId, data);

      return { success: true, result: { message: `Sliced sprite sheet for entity ${entityId}`, frameCount: frames.length } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to slice sprite sheet' };
    }
  },

  create_sprite_anim_clip: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          entityId: zEntityId,
          clipName: z.string(),
          frames: z.array(z.number().int().nonnegative()),
          fps: z.number().optional(),
          looping: z.boolean().optional(),
        }),
        args,
      );
      if (p.error) return p.error;

      const { entityId, clipName, frames, fps = 12, looping = true } = p.data;

      const existing = ownEntry(ctx.store.spriteSheets, entityId);
      if (!existing) {
        return { success: false, error: `No sprite sheet for entity ${entityId}` };
      }

      const clip: SpriteAnimClip = {
        name: clipName,
        frames,
        frameDurations: { type: 'uniform', duration: 1 / fps },
        looping,
        pingPong: false,
      };

      ctx.store.setSpriteSheet(entityId, {
        ...existing,
        clips: { ...existing.clips, [clipName]: clip },
      });

      return { success: true, result: { message: `Created animation clip "${clipName}"` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to create sprite anim clip' };
    }
  },

  set_sprite_animator: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          entityId: zEntityId,
          spriteSheetId: z.string(),
          currentClip: z.string().optional(),
          playing: z.boolean().optional(),
          speed: z.number().optional(),
        }),
        args,
      );
      if (p.error) return p.error;

      const { entityId, spriteSheetId, currentClip, playing = false, speed = 1 } = p.data;

      const data: SpriteAnimatorData = {
        spriteSheetId,
        currentClip: currentClip ?? null,
        frameIndex: 0,
        playing,
        speed,
      };
      ctx.store.setSpriteAnimator(entityId, data);

      return { success: true, result: { message: `Set sprite animator on entity ${entityId}` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to set sprite animator' };
    }
  },

  play_sprite_animation: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(z.object({ entityId: zEntityId, clipName: z.string() }), args);
      if (p.error) return p.error;
      const { entityId, clipName } = p.data;
      const existing = ownEntry(ctx.store.spriteAnimators, entityId);
      if (!existing) {
        return { success: false, error: `No sprite animator for entity ${entityId}` };
      }

      ctx.store.setSpriteAnimator(entityId, {
        ...existing,
        currentClip: clipName,
        playing: true,
        frameIndex: 0,
      });

      return { success: true, result: { message: `Playing animation "${clipName}"` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to play sprite animation' };
    }
  },

  set_anim_state_machine: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          entityId: zEntityId,
          states: z.record(z.string(), z.string()),
          transitions: z.array(zStateTransition),
          currentState: z.string(),
          parameters: z.record(z.string(), zAnimParamData),
        }),
        args,
      );
      if (p.error) return p.error;

      const { entityId, states, transitions, currentState, parameters } = p.data;
      const data: AnimationStateMachineData = {
        states,
        transitions: transitions as StateTransitionData[],
        currentState,
        parameters: parameters as Record<string, AnimParamData>,
      };
      ctx.store.setAnimationStateMachine(entityId, data);

      return { success: true, result: { message: `Set animation state machine on entity ${entityId}` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to set animation state machine' };
    }
  },

  set_anim_param: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({ entityId: zEntityId, paramName: z.string(), value: z.unknown() }),
        args,
      );
      if (p.error) return p.error;
      const { entityId, paramName, value } = p.data;
      const existing = ownEntry(ctx.store.animationStateMachines, entityId);
      if (!existing) {
        return { success: false, error: `No animation state machine for entity ${entityId}` };
      }

      const existingParam = existing.parameters[paramName];
      let updatedParam: AnimParamData;

      if (existingParam) {
        if (existingParam.type === 'bool') {
          updatedParam = { type: 'bool', value: value as boolean };
        } else if (existingParam.type === 'float') {
          updatedParam = { type: 'float', value: value as number };
        } else {
          updatedParam = { type: 'trigger', value: value as boolean };
        }
      } else {
        // Infer type from value
        if (typeof value === 'boolean') {
          updatedParam = { type: 'bool', value };
        } else if (typeof value === 'number') {
          updatedParam = { type: 'float', value };
        } else {
          updatedParam = { type: 'trigger', value: value as boolean };
        }
      }

      ctx.store.setAnimationStateMachine(entityId, {
        ...existing,
        parameters: { ...existing.parameters, [paramName]: updatedParam },
      });

      return { success: true, result: { message: `Set parameter "${paramName}"` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to set animation param' };
    }
  },
};

// ---------------------------------------------------------------------------
// Tilemap Commands
// ---------------------------------------------------------------------------

function makeTilemapLayer(name: string, mapSize: [number, number], visible = true): TilemapLayer {
  const [w, h] = mapSize;
  return {
    name,
    tiles: new Array<number | null>(w * h).fill(null),
    visible,
    opacity: 1,
    isCollision: false,
  };
}

const tilemapHandlers: Record<string, ToolHandler> = {
  create_tilemap: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          name: z.string().optional(),
          tilesetAssetId: z.string(),
          tileSize: zVec2.optional(),
          mapSize: zVec2.optional(),
          origin: z.enum(['TopLeft', 'Center']).optional(),
        }),
        args,
      );
      if (p.error) return p.error;

      const { name, tilesetAssetId, tileSize, mapSize, origin = 'TopLeft' } = p.data;

      const entityId = ctx.store.spawnEntity('plane', name ?? 'Tilemap');
      if (!entityId) {
        return { success: false, error: 'Failed to get entity ID after spawn' };
      }

      const resolvedTileSize: [number, number] = tileSize ?? [32, 32];
      const resolvedMapSize: [number, number] = mapSize ?? [20, 15];

      const data: TilemapData = {
        tilesetAssetId,
        tileSize: resolvedTileSize,
        mapSize: resolvedMapSize,
        layers: [makeTilemapLayer('Layer 0', resolvedMapSize)],
        origin,
      };
      ctx.store.setTilemapData(entityId, data);

      return { success: true, result: { message: `Created tilemap "${name ?? 'Tilemap'}"`, entityId } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to create tilemap' };
    }
  },

  import_tileset: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          assetId: z.string(),
          name: z.string().optional(),
          tileSize: zVec2,
          gridSize: zVec2,
          spacing: z.number().optional(),
          margin: z.number().optional(),
        }),
        args,
      );
      if (p.error) return p.error;

      const { assetId, name, tileSize, gridSize, spacing = 0, margin = 0 } = p.data;

      const data: TilesetData = {
        assetId,
        name: name ?? null,
        tileSize,
        gridSize,
        spacing,
        margin,
        tiles: [],
      };
      ctx.store.setTileset(assetId, data);

      return { success: true, result: { message: `Imported tileset "${name ?? assetId}"` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to import tileset' };
    }
  },

  set_tile: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          entityId: zEntityId,
          layerIndex: z.number().int().nonnegative(),
          x: z.number().int().nonnegative(),
          y: z.number().int().nonnegative(),
          tileIndex: z.number().int().nonnegative().nullable(),
        }),
        args,
      );
      if (p.error) return p.error;

      const { entityId, layerIndex, x, y, tileIndex } = p.data;

      const tilemap = ownEntry(ctx.store.tilemaps, entityId);
      if (!tilemap) {
        return { success: false, error: `No tilemap for entity ${entityId}` };
      }

      const [w] = tilemap.mapSize;
      const layers = tilemap.layers.map((layer, i) => {
        if (i !== layerIndex) return layer;
        const tiles = [...layer.tiles];
        tiles[y * w + x] = tileIndex;
        return { ...layer, tiles };
      });

      ctx.store.setTilemapData(entityId, { ...tilemap, layers });
      return { success: true, result: { message: `Set tile at (${x}, ${y}) in layer ${layerIndex}` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to set tile' };
    }
  },

  // In-app AI parity for OP-04: same validated contract as the manual picker.
  // Validation (shape vocabulary, layer/coordinate bounds) matches the engine's
  // `parse_set_tile_collision_shape` + `set_layer_collision_shape`, and the edit
  // routes through the SAME store action the manual UI calls, so it is undoable
  // and re-emitted identically.
  set_tile_collision_shape: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          entityId: zEntityId,
          layerIndex: z.number().int().nonnegative().max(0xffff_ffff),
          x: z.number().int().nonnegative().max(0xffff_ffff),
          y: z.number().int().nonnegative().max(0xffff_ffff),
          shape: z.enum([...TILE_COLLISION_SHAPES] as [CollisionShape, ...CollisionShape[]]),
        }),
        args,
      );
      if (p.error) return p.error;

      const { entityId, layerIndex, x, y, shape } = p.data;

      const tilemap = ownEntry(ctx.store.tilemaps, entityId);
      if (!tilemap) {
        return { success: false, error: `No tilemap for entity ${entityId}` };
      }
      if (layerIndex >= tilemap.layers.length) {
        return {
          success: false,
          error: `Layer ${layerIndex} out of range (tilemap has ${tilemap.layers.length} layers)`,
        };
      }
      const [w, h] = tilemap.mapSize;
      if (x >= w || y >= h) {
        return { success: false, error: `Tile (${x}, ${y}) is outside the ${w}x${h} map` };
      }

      const status = ctx.store.setTileCollisionShape(entityId, layerIndex, x, y, shape);
      return {
        success: true,
        result: {
          status,
          message: `Requested shape "${shape}" at (${x}, ${y}) in layer ${layerIndex}; awaiting the engine update. Stored shapes do not affect play physics yet.`,
        },
      };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : 'Failed to set tile collision shape',
      };
    }
  },

  // The same store action as the terrain brush. Only the engine knows whether the rules and the
  // region fit, so the answer waits for it.
  paint_terrain_region: async (args, ctx): Promise<ExecutionResult> => {
    const p = parseArgs(
      z.object({
        entityId: zEntityId,
        layerIndex: z.number().int().nonnegative().max(0xffff_ffff),
        x: z.number().int().nonnegative().max(0xffff_ffff),
        y: z.number().int().nonnegative().max(0xffff_ffff),
        width: z.number().int().min(1).max(0xffff_ffff),
        height: z.number().int().min(1).max(0xffff_ffff),
        ruleSetId: z.string(),
      }),
      args,
    );
    if (p.error) return p.error;
    const { entityId, layerIndex, x, y, width, height, ruleSetId } = p.data;
    const answer = await ctx.store.paintTerrainRegion(entityId, layerIndex, { x, y, width, height }, ruleSetId);
    switch (answer.status) {
      case 'done':
        return { success: true, result: { message: `Painted ${width}x${height} cells of layer ${layerIndex} at (${x}, ${y})` } };
      case 'unanswered':
        return { success: false, error: 'The engine did not answer in time. Look at the tilemap before you try again.' };
      default:
        return { success: false, error: `${answer.reason ?? 'The engine did not take the command'}. Nothing was painted.` };
    }
  },

  fill_tiles: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          entityId: zEntityId,
          layerIndex: z.number().int().nonnegative(),
          fromX: z.number().int().nonnegative(),
          fromY: z.number().int().nonnegative(),
          toX: z.number().int().nonnegative(),
          toY: z.number().int().nonnegative(),
          tileIndex: z.number().int().nonnegative().nullable(),
        }),
        args,
      );
      if (p.error) return p.error;

      const { entityId, layerIndex, fromX, fromY, toX, toY, tileIndex } = p.data;

      const tilemap = ownEntry(ctx.store.tilemaps, entityId);
      if (!tilemap) {
        return { success: false, error: `No tilemap for entity ${entityId}` };
      }

      const [w] = tilemap.mapSize;
      const layers = tilemap.layers.map((layer, i) => {
        if (i !== layerIndex) return layer;
        const tiles = [...layer.tiles];
        for (let y = fromY; y <= toY; y++) {
          for (let x = fromX; x <= toX; x++) {
            tiles[y * w + x] = tileIndex;
          }
        }
        return { ...layer, tiles };
      });

      const count = (toX - fromX + 1) * (toY - fromY + 1);
      ctx.store.setTilemapData(entityId, { ...tilemap, layers });
      return { success: true, result: { message: `Filled ${count} tiles in layer ${layerIndex}` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to fill tiles' };
    }
  },

  clear_tiles: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          entityId: zEntityId,
          layerIndex: z.number().int().nonnegative(),
          fromX: z.number().int().nonnegative().optional(),
          fromY: z.number().int().nonnegative().optional(),
          toX: z.number().int().nonnegative().optional(),
          toY: z.number().int().nonnegative().optional(),
        }),
        args,
      );
      if (p.error) return p.error;

      const { entityId, layerIndex, fromX, fromY, toX, toY } = p.data;

      const tilemap = ownEntry(ctx.store.tilemaps, entityId);
      if (!tilemap) {
        return { success: false, error: `No tilemap for entity ${entityId}` };
      }

      const [w, h] = tilemap.mapSize;
      const resolvedFromX = fromX ?? 0;
      const resolvedFromY = fromY ?? 0;
      const resolvedToX = toX ?? w - 1;
      const resolvedToY = toY ?? h - 1;

      const layers = tilemap.layers.map((layer, i) => {
        if (i !== layerIndex) return layer;
        const tiles = [...layer.tiles];
        for (let y = resolvedFromY; y <= resolvedToY; y++) {
          for (let x = resolvedFromX; x <= resolvedToX; x++) {
            tiles[y * w + x] = null;
          }
        }
        return { ...layer, tiles };
      });

      ctx.store.setTilemapData(entityId, { ...tilemap, layers });
      return { success: true, result: { message: `Cleared tiles in layer ${layerIndex}` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to clear tiles' };
    }
  },

  add_tilemap_layer: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({ entityId: zEntityId, name: z.string(), visible: z.boolean().optional() }),
        args,
      );
      if (p.error) return p.error;
      const { entityId, name, visible = true } = p.data;
      const tilemap = ownEntry(ctx.store.tilemaps, entityId);
      if (!tilemap) {
        return { success: false, error: `No tilemap for entity ${entityId}` };
      }

      const newLayer = makeTilemapLayer(name, tilemap.mapSize, visible);
      ctx.store.setTilemapData(entityId, { ...tilemap, layers: [...tilemap.layers, newLayer] });
      return { success: true, result: { message: `Added layer "${name}"`, layerIndex: tilemap.layers.length } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to add tilemap layer' };
    }
  },

  remove_tilemap_layer: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(z.object({ entityId: zEntityId, layerIndex: z.number().int().nonnegative() }), args);
      if (p.error) return p.error;
      const { entityId, layerIndex } = p.data;
      const tilemap = ownEntry(ctx.store.tilemaps, entityId);
      if (!tilemap) {
        return { success: false, error: `No tilemap for entity ${entityId}` };
      }
      if (tilemap.layers.length <= 1) {
        return { success: false, error: 'Cannot remove the last tilemap layer' };
      }

      const layers = tilemap.layers.filter((_, i) => i !== layerIndex);
      ctx.store.setTilemapData(entityId, { ...tilemap, layers });
      return { success: true, result: { message: `Removed layer ${layerIndex}` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to remove tilemap layer' };
    }
  },

  set_tilemap_layer: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          entityId: zEntityId,
          layerIndex: z.number().int().nonnegative(),
          name: z.string().optional(),
          visible: z.boolean().optional(),
          opacity: z.number().optional(),
        }),
        args,
      );
      if (p.error) return p.error;

      const { entityId, layerIndex, name, visible, opacity } = p.data;

      const tilemap = ownEntry(ctx.store.tilemaps, entityId);
      if (!tilemap) {
        return { success: false, error: `No tilemap for entity ${entityId}` };
      }

      const layers = tilemap.layers.map((layer, i) => {
        if (i !== layerIndex) return layer;
        return {
          ...layer,
          name: name ?? layer.name,
          visible: visible ?? layer.visible,
          opacity: opacity ?? layer.opacity,
        };
      });

      ctx.store.setTilemapData(entityId, { ...tilemap, layers });
      return { success: true, result: { message: `Updated layer ${layerIndex}` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to set tilemap layer' };
    }
  },

  resize_tilemap: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          entityId: zEntityId,
          width: z.number().int().positive(),
          height: z.number().int().positive(),
        }),
        args,
      );
      if (p.error) return p.error;

      const { entityId, width, height } = p.data;
      const tilemap = ownEntry(ctx.store.tilemaps, entityId);
      if (!tilemap) {
        return { success: false, error: `No tilemap for entity ${entityId}` };
      }

      ctx.store.setTilemapData(entityId, resizeTilemap(tilemap, width, height));
      return { success: true, result: { message: `Resized tilemap to ${width}x${height}` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to resize tilemap' };
    }
  },

  get_tilemap: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(z.object({ entityId: zEntityId }), args);
      if (p.error) return p.error;
      const { entityId } = p.data;
      const data = ownEntry(ctx.store.tilemaps, entityId);
      if (!data) {
        return { success: false, error: `No tilemap for entity ${entityId}` };
      }
      return { success: true, result: data };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to get tilemap' };
    }
  },
};

// ---------------------------------------------------------------------------
// 2D Physics Commands
// ---------------------------------------------------------------------------

const physics2dHandlers: Record<string, ToolHandler> = {
  set_physics2d: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({ entityId: zEntityId }).merge(zPhysics2dData),
        args,
      );
      if (p.error) return p.error;
      const { entityId, ...physicsArgs } = p.data;
      // `ownEntry`, not a bare index read: `zEntityId` is `z.string().min(1)`, so it
      // accepts `'__proto__'`, and `ctx.store.physics2d['__proto__']` then returns
      // `Object.prototype` — truthy, so the `??` fallback never fires and the merge
      // below builds a near-empty full-replace payload (PF-1167).
      const existing = ownEntry(ctx.store.physics2d, entityId) ?? defaultPhysics2dData();
      // omitUndefinedValues, not a bare spread: zod leaves an absent key
      // absent, but an input key present with `undefined` survives the parse
      // as an own key, and that key would overwrite a real value on `existing`
      // instead of leaving it alone. The helper strips it at runtime.
      const data: Physics2dData = { ...existing, ...omitUndefinedValues(physicsArgs) };
      ctx.store.setPhysics2d(entityId, data, true);
      return { success: true, result: { message: `Set 2D physics on entity ${entityId}` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to set 2D physics' };
    }
  },

  remove_physics2d: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(z.object({ entityId: zEntityId }), args);
      if (p.error) return p.error;
      ctx.store.removePhysics2d(p.data.entityId);
      return { success: true, result: { message: `Removed 2D physics from entity ${p.data.entityId}` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to remove 2D physics' };
    }
  },

  get_physics2d: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(z.object({ entityId: zEntityId }), args);
      if (p.error) return p.error;
      const { entityId } = p.data;
      const data = ownEntry(ctx.store.physics2d, entityId);
      if (!data) {
        return { success: false, error: `No 2D physics data for entity ${entityId}` };
      }
      return { success: true, result: data };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to get 2D physics' };
    }
  },

  set_gravity2d: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({ x: z.number().optional(), y: z.number().optional() }),
        args,
      );
      if (p.error) return p.error;
      const { x = 0, y = -9.81 } = p.data;
      ctx.store.setGravity2d(x, y);
      return { success: true, result: { message: `2D gravity set to (${x}, ${y})` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to set 2D gravity' };
    }
  },

  set_debug_physics2d: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(z.object({ enabled: z.boolean() }), args);
      if (p.error) return p.error;
      const { enabled } = p.data;
      ctx.store.setDebugPhysics2d(enabled);
      return { success: true, result: { message: `2D physics debug ${enabled ? 'enabled' : 'disabled'}` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to set debug physics 2D' };
    }
  },

  apply_force2d: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          entityId: zEntityId,
          force: zVec2,
        }),
        args,
      );
      if (p.error) return p.error;
      // The engine drops forces outside Play, so a success here would be untrue.
      if (ctx.store.engineMode !== 'play') return { success: false, error: FORCE_NEEDS_PLAY };
      const { object, error } = await askAbout(ctx, p.data.entityId);
      if (error) return error;
      if (!object.physics2dEnabled) return { success: false, error: `${object.name ?? p.data.entityId} has no 2D physics, so this does nothing to it.` };
      const [forceX, forceY] = p.data.force;
      ctx.dispatchCommand('apply_force2d', { entityId: p.data.entityId, forceX, forceY });
      return { success: true, result: { message: `Applied a force to ${p.data.entityId}. It goes on until Play stops; use apply_impulse2d for a single push.` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to apply 2D force' };
    }
  },

  apply_impulse2d: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          entityId: zEntityId,
          impulse: zVec2,
        }),
        args,
      );
      if (p.error) return p.error;
      if (ctx.store.engineMode !== 'play') return { success: false, error: FORCE_NEEDS_PLAY };
      const { object, error } = await askAbout(ctx, p.data.entityId);
      if (error) return error;
      if (!object.physics2dEnabled) return { success: false, error: `${object.name ?? p.data.entityId} has no 2D physics, so this does nothing to it.` };
      const [impulseX, impulseY] = p.data.impulse;
      ctx.dispatchCommand('apply_impulse2d', { entityId: p.data.entityId, impulseX, impulseY });
      return { success: true, result: { message: `Applied an impulse to ${p.data.entityId}` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to apply 2D impulse' };
    }
  },

  raycast2d: async (args, _ctx): Promise<ExecutionResult> => {
    // Stub: validates the documented ray shape but the query itself only
    // runs at runtime, via forge.physics2d.raycast() in Play mode scripts.
    const p = parseArgs(z.object({
      originX: z.number(),
      originY: z.number(),
      directionX: z.number(),
      directionY: z.number(),
      maxDistance: z.number().optional(),
    }), args);
    if (p.error) return p.error;
    return { success: false, error: '2D raycasts are a runtime-only query. Use forge.physics2d.raycast() in scripts during Play mode.' };
  },

  // THE READS. `get_joint_2d`, `list_joints_2d` and `get_camera_2d` are armed in
  // the engine (`core/commands/physics.rs` and `sprites.rs`, via
  // `QueryRequest::Joint2dState`, `ListJoints2d` and `Camera2dState`) and had no
  // TypeScript producer at all, so nothing could ask for them from chat or over
  // MCP — the module was finished and never wired (#9351, agent-operations §7).
  //
  // They read the STORE, not the engine, which is what every other `get_*`
  // handler beside them does (`get_tilemap`, `get_sprite`, `get_physics`). The
  // store is the mirror the engine keeps current through `physicsEvents.ts`, so
  // a read is synchronous and needs no round trip; the engine arms stay the path
  // for a consumer that wants to ask the engine directly.
  get_joint_2d: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(z.object({ entityId: zEntityId }), args);
      if (p.error) return p.error;
      const { entityId } = p.data;
      // `ownEntry`, not a bare index read: `zEntityId` is `z.string().min(1)`,
      // so it accepts `'__proto__'`, and `joints2d['__proto__']` returns
      // `Object.prototype` — truthy, so a missing-entity check on the bare read
      // would report a joint that does not exist (PF-1167).
      const data = ownEntry(ctx.store.joints2d, entityId);
      if (!data) {
        return { success: false, error: `No 2D joint for entity ${entityId}` };
      }
      return { success: true, result: data };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to get 2D joint' };
    }
  },

  list_joints_2d: async (args, ctx): Promise<ExecutionResult> => {
    try {
      // An explicit EMPTY schema, not an absent one. `manifestSchemaParity`
      // requires every command in a pinned category to resolve to a handler
      // schema, and "takes no arguments" is a claim worth stating rather than
      // a gap in the parse coverage. `z.object({})` is non-strict, so nothing
      // that used to pass is now rejected.
      const p = parseArgs(z.object({}), args);
      if (p.error) return p.error;
      // `Object.entries`, so an inherited key can never surface as a joint.
      const joints = Object.entries(ctx.store.joints2d).map(([entityId, joint]) => ({
        entityId,
        ...joint,
      }));
      return { success: true, result: { joints, count: joints.length } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to list 2D joints' };
    }
  },

  // The 2D camera is a SINGLETON in both the engine and the store —
  // `QueryRequest::Camera2dState` takes no entity, and the slice holds
  // `camera2dData: Camera2dData | null`. `null` means the scene has no 2D
  // camera, reported as such rather than as an empty object: "no camera" and "a
  // camera with no settings" are different answers.
  get_camera_2d: async (args, ctx): Promise<ExecutionResult> => {
    try {
      // See `list_joints_2d`: an explicit empty schema, not an absent one.
      const p = parseArgs(z.object({}), args);
      if (p.error) return p.error;
      const camera = ctx.store.camera2dData;
      if (!camera) {
        return { success: false, error: 'No 2D camera in this scene' };
      }
      return { success: true, result: camera };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to get 2D camera' };
    }
  },
};

// ---------------------------------------------------------------------------
// Skeleton 2D Commands
// ---------------------------------------------------------------------------

function defaultSkeleton2d(): SkeletonData2d {
  return {
    bones: [],
    slots: [],
    skins: {},
    activeSkin: 'default',
    ikConstraints: [],
  };
}

/** What a value IS, for an error message that names the caller's mistake. */
function jsonKind(value: unknown): string {
  if (value === null) return 'null';
  // A round-tripped array hole reads back as `undefined` through an indexed access,
  // and `a undefined` reads like a typo rather than a diagnosis.
  if (value === undefined) return 'missing';
  if (Array.isArray(value)) return 'an array';
  return `a ${typeof value}`;
}

/**
 * An array of objects, checked by INDEX. `.every`/`.some`/`.filter` skip a hole
 * entirely, so a callback form reports itself satisfied on input it never looked
 * at (PF-1143) — and `for...of` yields `undefined` for a hole rather than
 * skipping it, so the guard would admit an array whose consumer throws.
 */
function rejectNonObjectEntries(value: unknown, field: string): string | null {
  if (!Array.isArray(value)) return `\`${field}\` must be an array, got ${jsonKind(value)}`;
  for (let i = 0; i < value.length; i += 1) {
    const entry = value[i];
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      return `\`${field}[${i}]\` is ${jsonKind(entry)}, not an object`;
    }
  }
  return null;
}

type SkeletonImportResult =
  | { ok: true; data: SkeletonData2d }
  | { ok: false; reason: string };

/**
 * `import_skeleton_json` hands `JSON.parse` a caller-supplied string, and that
 * result is whatever the file says: `null`, a string, an array, or an object whose
 * `bones` is a number. Every reader downstream (`bones.find`, `[...ikConstraints]`,
 * the inspector's `.map`) assumes the stored copy is well-shaped, so one malformed
 * import throws somewhere far from the import that caused it.
 *
 * This used to coerce all of that to an empty skeleton and report `success: true`.
 * That is the destructive direction: `setSkeleton2d` is a full replace, so a
 * mistyped file silently REPLACED a real rig with nothing while the tool call
 * reported that it had imported one. A rejection names the field instead, and the
 * store is left untouched.
 *
 * Containers and identity only — the numeric per-bone fields are defaulted at the
 * wire boundary by `buildWireSkeletonData2d`. What cannot be defaulted is a bone's
 * `name` (every lookup in this file is `bones.find(b => b.name === …)`) or the
 * `parentBone` that places it in the tree.
 */
function normalizeImportedSkeleton(parsed: unknown): SkeletonImportResult {
  const base = defaultSkeleton2d();
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: `expected a JSON object describing a skeleton, got ${jsonKind(parsed)}` };
  }

  const src = parsed as Record<string, unknown>;

  if (!Object.hasOwn(src, 'bones')) {
    return { ok: false, reason: 'missing required field `bones`' };
  }
  const boneError = rejectNonObjectEntries(src.bones, 'bones');
  if (boneError) return { ok: false, reason: boneError };
  const rawBones = src.bones as Record<string, unknown>[];
  if (rawBones.length === 0) {
    return { ok: false, reason: '`bones` is empty — importing it would replace the entity\'s rig with nothing' };
  }

  const names = new Set<string>();
  for (let i = 0; i < rawBones.length; i += 1) {
    const name = rawBones[i]!.name;
    if (typeof name !== 'string' || name.length === 0) {
      return { ok: false, reason: `\`bones[${i}]\` has no \`name\` — every bone lookup here is by name` };
    }
    if (names.has(name)) {
      return { ok: false, reason: `\`bones[${i}]\` repeats the bone name "${name}" — a name lookup would always resolve to the first` };
    }
    names.add(name);
  }
  for (let i = 0; i < rawBones.length; i += 1) {
    const parent = rawBones[i]!.parentBone;
    if (parent === undefined || parent === null) continue;
    if (typeof parent !== 'string') {
      return { ok: false, reason: `\`bones[${i}].parentBone\` is ${jsonKind(parent)}, not a bone name or null` };
    }
    if (!names.has(parent)) {
      return { ok: false, reason: `\`bones[${i}].parentBone\` names "${parent}", which is not among the imported bones` };
    }
  }

  // Every `parentBone` naming a real bone still permits a cycle (a -> b -> a), and a
  // cycle is not merely invalid data — it is unreachable from the root, so the
  // inspector's tree silently omits those bones while the engine's world-position
  // walk visits every bone including the ones inside the loop. This is the last
  // boundary that sees the whole rig at once, so it is the one that can say which
  // bones form the cycle rather than leaving a rig that half-renders.
  const parentOf = new Map<string, string | null>();
  for (const raw of rawBones) {
    const parent = raw.parentBone;
    parentOf.set(raw.name as string, typeof parent === 'string' ? parent : null);
  }
  // Bones proven to reach a root. Sharing this across the outer loop keeps the scan
  // linear — without it a long chain is re-walked once per bone on it.
  const acyclic = new Set<string>();
  for (const raw of rawBones) {
    const start = raw.name as string;
    if (acyclic.has(start)) continue;
    const path: string[] = [];
    const onPath = new Set<string>();
    let current: string | null = start;
    while (current !== null && !acyclic.has(current)) {
      if (onPath.has(current)) {
        const cycle = path.slice(path.indexOf(current));
        return {
          ok: false,
          reason: `\`parentBone\` forms a cycle: ${cycle.map(n => `"${n}"`).join(' -> ')} -> "${current}". A bone inside a cycle has no root, so it would never appear in the hierarchy.`,
        };
      }
      onPath.add(current);
      path.push(current);
      current = parentOf.get(current) ?? null;
    }
    for (const name of path) acyclic.add(name);
  }

  for (const field of ['slots', 'ikConstraints'] as const) {
    if (!Object.hasOwn(src, field)) continue;
    const error = rejectNonObjectEntries(src[field], field);
    if (error) return { ok: false, reason: error };
  }

  // `boneChain` was the one field this function stored by cast rather than by
  // check, and the cast says `string[]` about whatever the file happened to hold.
  // The damage is not a crash — every reader defends itself (`boneNameList`
  // returns `[]` for a non-array, the outbound builder drops the chain and warns)
  // — it is the exact failure this function exists to prevent: the import reports
  // success, `setSkeleton2d` replaces the rig, and the solver then silently skips
  // a constraint whose chain is a number or names bones the rig does not have.
  // Checked by INDEX for the PF-1143 reason: a round-tripped hole arrives as the
  // `null` a callback form would never look at.
  if (Object.hasOwn(src, 'ikConstraints')) {
    const constraints = src.ikConstraints as Record<string, unknown>[];
    for (let i = 0; i < constraints.length; i += 1) {
      const chain = constraints[i]!.boneChain;
      if (chain === undefined) {
        return { ok: false, reason: `\`ikConstraints[${i}]\` has no \`boneChain\` — a constraint is the bones it solves` };
      }
      if (!Array.isArray(chain)) {
        return { ok: false, reason: `\`ikConstraints[${i}].boneChain\` is ${jsonKind(chain)}, not an array of bone names` };
      }
      for (let j = 0; j < chain.length; j += 1) {
        const boneName: unknown = chain[j];
        if (typeof boneName !== 'string' || boneName.length === 0) {
          return { ok: false, reason: `\`ikConstraints[${i}].boneChain[${j}]\` is ${jsonKind(boneName)}, not a bone name` };
        }
        if (!names.has(boneName)) {
          return { ok: false, reason: `\`ikConstraints[${i}].boneChain[${j}]\` names "${boneName}", which is not among the imported bones` };
        }
      }
    }
  }

  if (Object.hasOwn(src, 'skins')) {
    const skins = src.skins;
    if (typeof skins !== 'object' || skins === null || Array.isArray(skins)) {
      return { ok: false, reason: `\`skins\` must be an object keyed by skin name, got ${jsonKind(skins)}` };
    }
  }
  if (Object.hasOwn(src, 'activeSkin') && typeof src.activeSkin !== 'string') {
    return { ok: false, reason: `\`activeSkin\` must be a string, got ${jsonKind(src.activeSkin)}` };
  }

  return {
    ok: true,
    data: {
      bones: rawBones as unknown as SkeletonData2d['bones'],
      slots: (Object.hasOwn(src, 'slots') ? src.slots : base.slots) as SkeletonData2d['slots'],
      skins: (Object.hasOwn(src, 'skins') ? src.skins : base.skins) as SkeletonData2d['skins'],
      activeSkin: Object.hasOwn(src, 'activeSkin') ? (src.activeSkin as string) : base.activeSkin,
      ikConstraints: (Object.hasOwn(src, 'ikConstraints')
        ? src.ikConstraints
        : base.ikConstraints) as SkeletonData2d['ikConstraints'],
    },
  };
}

const skeleton2dHandlers: Record<string, ToolHandler> = {
  create_skeleton2d: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({ entityId: zEntityId }),
        args,
      );
      if (p.error) return p.error;
      const { entityId } = p.data;
      ctx.store.setSkeleton2d(entityId, defaultSkeleton2d());
      return { success: true, result: { message: `Created skeleton on entity ${entityId}` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to create skeleton 2D' };
    }
  },

  add_bone2d: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          entityId: zEntityId,
          boneName: z.string(),
          parentBone: z.string().optional(),
          position: zVec2.optional(),
          rotation: z.number().optional(),
          length: z.number().optional(),
        }),
        args,
      );
      if (p.error) return p.error;

      const { entityId, boneName, parentBone, position, rotation = 0, length = 1 } = p.data;

      const existing = ownEntry(ctx.store.skeletons2d, entityId) ?? defaultSkeleton2d();
      const bone: Bone2dDef = {
        name: boneName,
        parentBone: parentBone ?? null,
        localPosition: position ?? [0, 0],
        localRotation: rotation,
        localScale: [1, 1],
        length,
        color: [1, 1, 1, 1],
      };

      ctx.store.setSkeleton2d(entityId, { ...existing, bones: [...existing.bones, bone] });
      return { success: true, result: { message: `Added bone "${boneName}"` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to add bone 2D' };
    }
  },

  remove_bone2d: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(z.object({ entityId: zEntityId, boneName: z.string() }), args);
      if (p.error) return p.error;
      const { entityId, boneName } = p.data;
      const existing = ownEntry(ctx.store.skeletons2d, entityId);
      if (!existing) {
        return { success: false, error: `No skeleton for entity ${entityId}` };
      }

      ctx.store.setSkeleton2d(entityId, {
        ...existing,
        bones: existing.bones.filter(b => b.name !== boneName),
      });
      return { success: true, result: { message: `Removed bone "${boneName}"` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to remove bone 2D' };
    }
  },

  update_bone2d: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          entityId: zEntityId,
          boneName: z.string(),
          position: zVec2.optional(),
          rotation: z.number().optional(),
          // Published by the manifest since the tool shipped, but never read here,
          // so a requested scale was dropped while the call reported success (#10498).
          scale: zVec2.optional(),
          length: z.number().optional(),
        }),
        args,
      );
      if (p.error) return p.error;

      const { entityId, boneName, position, rotation, scale, length } = p.data;

      const existing = ownEntry(ctx.store.skeletons2d, entityId);
      if (!existing) {
        return { success: false, error: `No skeleton for entity ${entityId}` };
      }

      // Same silent-success shape as add_keyframe2d: an unknown bone changed nothing.
      if (!existing.bones.some(b => b.name === boneName)) {
        return { success: false, error: `No bone "${boneName}" on entity ${entityId}` };
      }

      const bones = existing.bones.map(b => {
        if (b.name !== boneName) return b;
        return {
          ...b,
          localPosition: position ?? b.localPosition,
          localRotation: rotation ?? b.localRotation,
          localScale: scale ?? b.localScale,
          length: length ?? b.length,
        };
      });

      ctx.store.setSkeleton2d(entityId, { ...existing, bones });
      return { success: true, result: { message: `Updated bone "${boneName}"` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to update bone 2D' };
    }
  },

  create_skeletal_animation2d: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          entityId: zEntityId,
          animName: z.string(),
          // The manifest published `duration` (and called this tool's name `name`)
          // while this handler hardcoded 1 second, so the requested length was
          // dropped and a call following the schema was rejected (#10498).
          duration: z.number().positive().optional(),
          looping: z.boolean().optional(),
        }),
        args,
      );
      if (p.error) return p.error;

      const { entityId, animName, duration = 1, looping = true } = p.data;

      // The engine holds ONE clip per entity (`SkeletalAnimation2d` is a component,
      // and a scene save writes that one), so a new clip replaces the old one there.
      // The store used to append instead, which showed clips the next reload would
      // drop, and none of them reached the engine at all, so nothing was saved
      // (#10498). The engine is now told, and the store mirrors what it keeps.
      const replaced = (ownEntry(ctx.store.skeletalAnimations2d, entityId) ?? [])
        .map(anim => anim.name)
        .filter(name => name !== animName);
      const anim: SkeletalAnimation2d = {
        name: animName,
        duration,
        looping,
        tracks: {},
      };

      ctx.dispatchCommand('create_skeletal_animation2d', { entityId, animationName: animName, duration, looping });
      ctx.store.setSkeletalAnimations2d(entityId, [anim]);
      const message = replaced.length > 0
        ? `Created skeletal animation "${animName}". It replaces ${replaced.map(n => `"${n}"`).join(', ')}: an entity holds one skeletal animation.`
        : `Created skeletal animation "${animName}"`;
      return { success: true, result: { message } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to create skeletal animation 2D' };
    }
  },

  add_keyframe2d: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          entityId: zEntityId,
          animName: z.string(),
          boneName: z.string(),
          // Seconds, as the manifest and the engine both say. This handler used to
          // require a `frame` index (divided by 24) that the manifest never
          // published, so a call following the schema was always rejected, and
          // `easing` was dropped (#10498).
          time: z.number().nonnegative(),
          position: zVec2.optional(),
          rotation: z.number().optional(),
          easing: z.enum(['linear', 'ease_in', 'ease_out', 'ease_in_out', 'step']).optional(),
        }),
        args,
      );
      if (p.error) return p.error;

      const { entityId, animName, boneName, time, position, rotation, easing = 'linear' } = p.data;

      const existing = ownEntry(ctx.store.skeletalAnimations2d, entityId);
      if (!existing) {
        return { success: false, error: `No skeletal animations for entity ${entityId}` };
      }

      const keyframe: BoneKeyframe2d = {
        time,
        position,
        rotation,
        easing,
      };

      // An unknown animation name used to leave every animation unchanged while
      // the call reported success, so the caller never learned nothing was added.
      if (!existing.some(anim => anim.name === animName)) {
        return { success: false, error: `No skeletal animation "${animName}" on entity ${entityId}` };
      }

      const animations = existing.map(anim => {
        if (anim.name !== animName) return anim;
        // Ordered by time, replacing a keyframe at the same time, as the engine's
        // `insert_keyframe_sorted` keeps its copy: the player assumes that order.
        const track = (anim.tracks[boneName] ?? []).filter(k => k.time !== time);
        const at = track.findIndex(k => k.time > time);
        const ordered = at === -1 ? [...track, keyframe] : [...track.slice(0, at), keyframe, ...track.slice(at)];
        return {
          ...anim,
          tracks: { ...anim.tracks, [boneName]: ordered },
        };
      });

      // The engine applies the keyframe to its clip, which is what a scene save
      // writes; the store copy alone was lost on reload (#10498).
      ctx.dispatchCommand('add_keyframe2d', {
        entityId,
        animationName: animName,
        boneName,
        time,
        positionX: position?.[0],
        positionY: position?.[1],
        rotation,
        easing: toEngineEasing2d(easing),
      });
      ctx.store.setSkeletalAnimations2d(entityId, animations);
      return { success: true, result: { message: `Added keyframe at ${time}s for bone "${boneName}"` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to add keyframe 2D' };
    }
  },

  play_skeletal_animation2d: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(z.object({ entityId: zEntityId, animName: z.string() }), args);
      if (p.error) return p.error;
      const { entityId, animName } = p.data;
      // The engine ignores a name its clip does not have, so check first and say
      // so, rather than report a play that never starts.
      const clips = ownEntry(ctx.store.skeletalAnimations2d, entityId) ?? [];
      if (!clips.some(anim => anim.name === animName)) {
        return { success: false, error: `No skeletal animation "${animName}" on entity ${entityId}` };
      }
      // This used to call the store's `playAnimation`, which sends the 3D glTF
      // `play_animation` command, so a 2D skeletal clip never played (#10498).
      ctx.dispatchCommand('play_skeletal_animation2d', { entityId, animationName: animName });
      return { success: true, result: { message: `Playing skeletal animation "${animName}"` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to play skeletal animation 2D' };
    }
  },

  set_skeleton2d_skin: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          entityId: zEntityId,
          skinName: z.string(),
        }),
        args,
      );
      if (p.error) return p.error;
      const { entityId, skinName } = p.data;

      const existing = ownEntry(ctx.store.skeletons2d, entityId) ?? defaultSkeleton2d();
      // Changing to a skin the rig already has must keep what is attached to it.
      const skin = ownEntry(existing.skins, skinName) ?? { name: skinName, attachments: {} };

      ctx.store.setSkeleton2d(entityId, {
        ...existing,
        skins: { ...existing.skins, [skinName]: skin },
        activeSkin: skinName,
      });
      return { success: true, result: { message: `Set skin "${skinName}"` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to set skeleton 2D skin' };
    }
  },

  create_ik_chain2d: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          entityId: zEntityId,
          // `name` + `bones` is the vocabulary the MCP manifest publishes, so an
          // LLM following the documented schema sent a payload this handler used to
          // reject outright. `chainName` + `startBone`/`endBone` is the traversal
          // form it shipped with, and is what the auto-rigger's own `IKChain` speaks.
          // Both are accepted; neither is guessed at.
          name: z.string().min(1).optional(),
          chainName: z.string().min(1).optional(),
          bones: z.array(z.string().min(1)).min(2).max(MAX_IK_BONE_CHAIN_2D).optional(),
          startBone: z.string().min(1).optional(),
          endBone: z.string().min(1).optional(),
          targetEntityId: zEntityId.optional(),
          bendDirection: z.number().optional(),
          mix: z.number().min(0).max(1).optional(),
        }),
        args,
      );
      if (p.error) return p.error;

      const { entityId, bones: explicitChain, startBone, endBone, targetEntityId, bendDirection, mix } = p.data;
      const chainName = p.data.name ?? p.data.chainName;
      if (!chainName) {
        return { success: false, error: 'Missing name (or chainName) for the IK chain' };
      }

      const existing = ownEntry(ctx.store.skeletons2d, entityId) ?? defaultSkeleton2d();

      let boneChain: string[];
      if (explicitChain) {
        boneChain = explicitChain;
      } else if (startBone && endBone) {
        // Walk endBone's parents up to startBone. `parentBone` is caller-supplied
        // data, so a cycle (a -> b -> a) is representable and would spin forever;
        // the seen-set ends the walk instead of hanging the tab.
        const chain: string[] = [];
        const seen = new Set<string>();
        let current: string | null = endBone;
        while (current && current !== startBone && !seen.has(current)) {
          seen.add(current);
          chain.unshift(current);
          const bone = existing.bones.find(b => b.name === current);
          current = bone?.parentBone ?? null;
        }
        if (current !== startBone) {
          return {
            success: false,
            error: `No bone path from "${startBone}" to "${endBone}" — check the parentBone hierarchy`,
          };
        }
        chain.unshift(startBone);
        if (chain.length < 2) {
          return { success: false, error: 'startBone and endBone must name different bones' };
        }
        if (chain.length > MAX_IK_BONE_CHAIN_2D) {
          return {
            success: false,
            error: `Bone path is ${chain.length} long, over the ${MAX_IK_BONE_CHAIN_2D} limit`,
          };
        }
        boneChain = chain;
      } else {
        return { success: false, error: 'Provide either bones, or both startBone and endBone' };
      }

      const ik: IkConstraint2d = {
        name: chainName,
        boneChain,
        // Was hardcoded to 0 with no way to override, so every constraint the AI
        // created was inert: the engine's solver skips any whose target entity it
        // cannot find, and 0 — a number, where the engine field is an `EntityId`
        // UUID string — matches nothing. Absent means "no target yet", which the
        // solver also skips, but the user can pick one in the panel; a bogus id
        // looks configured and never will be.
        targetEntityId: targetEntityId ?? '',
        // Normalized to ±1 — the engine treats the sign, not the magnitude.
        // Omitted and `0` both mean "bend positive"; only a negative flips it.
        bendDirection: (bendDirection ?? 1) < 0 ? -1 : 1,
        mix: mix ?? 1,
      };

      ctx.store.setSkeleton2d(entityId, {
        ...existing,
        ikConstraints: [...existing.ikConstraints, ik],
      });
      return { success: true, result: { message: `Created IK chain "${chainName}"` } };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to create IK chain 2D' };
    }
  },

  get_skeleton2d: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(z.object({ entityId: zEntityId }), args);
      if (p.error) return p.error;
      const { entityId } = p.data;
      const data = ownEntry(ctx.store.skeletons2d, entityId);
      if (!data) {
        return { success: false, error: `No skeleton data for entity ${entityId}` };
      }
      return { success: true, result: data };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to get skeleton 2D' };
    }
  },

  import_skeleton_json: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          entityId: zEntityId,
          // `jsonData` is the name the MCP manifest publishes, so it is the only
          // spelling a caller following the documented schema sends — and this
          // handler read `json`, which the manifest has never mentioned, so every
          // documented call failed validation. `json` stays accepted because it is
          // the spelling the handler shipped with; neither is guessed at.
          jsonData: z.string().optional(),
          json: z.string().optional(),
          format: z.enum(['custom', 'dragonbones', 'spine']).optional(),
        }),
        args,
      );
      if (p.error) return p.error;
      const { entityId, format } = p.data;
      const source = p.data.jsonData ?? p.data.json;
      if (source === undefined) {
        return { success: false, error: 'Missing jsonData — the skeleton JSON to import' };
      }
      // The manifest advertised dragonbones and spine. Neither has ever had a
      // converter here, and both are genuinely different schemas: read as the
      // custom format, a DragonBones file has no top-level `bones` at all. Naming
      // that beats importing an empty rig and calling it success.
      if (format !== undefined && format !== 'custom') {
        return {
          success: false,
          error: `Skeleton format "${format}" is not supported yet — only "custom" (SpawnForge's own skeleton JSON) can be imported. Convert the file first.`,
        };
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(source);
      } catch (err) {
        return {
          success: false,
          error: `jsonData is not valid JSON: ${err instanceof Error ? err.message : 'parse failed'}`,
        };
      }

      const imported = normalizeImportedSkeleton(parsed);
      if (!imported.ok) {
        // `setSkeleton2d` is a full replace, so the store is deliberately left
        // untouched: a rejected import must not cost the caller the rig they had.
        return { success: false, error: `Skeleton JSON rejected — ${imported.reason}` };
      }
      // `normalizeImportedSkeleton` does not bound IK chains — the payload builder
      // does, because the engine's own limit lives there. A file whose chain was
      // truncated or whose bend direction was collapsed still imports, but the caller
      // is told what changed rather than discovering it from a bone that will not move.
      const warnings = collectSkeleton2dWarnings(imported.data);
      ctx.store.setSkeleton2d(entityId, imported.data);
      return {
        success: true,
        result: {
          message: `Imported skeleton with ${imported.data.bones.length} bone(s) for entity ${entityId}`,
          // `ExecutionResult` has no warning field, so these ride inside `result`.
          ...(warnings.length > 0 ? { warnings } : {}),
        },
      };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to import skeleton JSON' };
    }
  },

  auto_weight_skeleton2d: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const p = parseArgs(
        z.object({
          entityId: zEntityId,
          // Accepted, deliberately not forwarded, and no longer published by the
          // manifest — see the PF-1186 note below. A caller that still sends either
          // gets its weighting done and is told the knob did nothing, which beats
          // failing a call the engine would have honoured anyway.
          method: z.enum(['heat', 'envelope']).optional(),
          iterations: z.number().int().min(1).max(100).optional(),
        }),
        args,
      );
      if (p.error) return p.error;
      const { entityId, method, iterations } = p.data;
      const existing = ownEntry(ctx.store.skeletons2d, entityId);
      if (!existing) {
        return { success: false, error: `No skeleton for entity ${entityId}` };
      }
      // `auto_weight_skeleton2d` is a real engine command that recomputes every mesh
      // attachment's vertex weights in place and emits SKELETON2D_UPDATED. Re-dispatching
      // `setSkeleton2d` instead did the opposite of what it says: that sends a
      // full-replace `create_skeleton2d` built from the STORE mirror, whose attachment
      // type carries no `weights` field at all — so it would overwrite the weights this
      // command exists to compute.
      //
      // PF-1186: the engine accepts `method` and `iterations` and acts on neither
      // — `compute_linear_weights(.., _iterations: u32)` discards the count and
      // `method` is only logged, so `heat` and `envelope` are the same output.
      // Forwarding them made the tool report that it had honoured a choice it had
      // not, so they are dropped from the payload and from the manifest until the
      // engine really implements them, and a caller who sends one is told.
      ctx.dispatchCommand('auto_weight_skeleton2d', { entityId });
      const ignored = [
        method !== undefined ? 'method' : null,
        iterations !== undefined ? 'iterations' : null,
      ].filter((field): field is string => field !== null);
      return {
        success: true,
        result: {
          message: `Auto-weighting skeleton for entity ${entityId}`,
          ...(ignored.length > 0
            ? {
                warning: `Ignored ${ignored.join(' and ')}: the engine's weighting has no such option yet (PF-1186).`,
              }
            : {}),
        },
      };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Failed to auto-weight skeleton 2D' };
    }
  },

  add_skeleton2d_mesh_attachment: async (args, ctx): Promise<ExecutionResult> => {
    try {
      const zVertexWeights = z.object({
        bones: z.array(z.string()),
        weights: z.array(z.number()),
      });
      const p = parseArgs(
        z.object({
          entityId: zEntityId,
          skinName: z.string().min(1),
          attachmentName: z.string().min(1),
          vertices: z.array(zVec2),
          uvs: z.array(zVec2),
          triangles: z.array(z.number().int().nonnegative()),
          weights: z.array(zVertexWeights),
        }),
        args,
      );
      if (p.error) return p.error;
      const { entityId, skinName, attachmentName, vertices, uvs, triangles, weights } = p.data;

      if (vertices.length !== weights.length) {
        return {
          success: false,
          error: `vertices.length (${vertices.length}) must equal weights.length (${weights.length})`,
        };
      }

      ctx.dispatchCommand('add_skeleton2d_mesh_attachment', {
        entityId,
        skinName,
        attachmentName,
        vertices,
        uvs,
        triangles,
        weights,
      });

      return {
        success: true,
        result: {
          message: `Added mesh attachment "${attachmentName}" to skin "${skinName}" on entity ${entityId}`,
        },
      };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : 'Failed to add skeleton 2D mesh attachment',
      };
    }
  },
};

// ---------------------------------------------------------------------------
// Combined export
// ---------------------------------------------------------------------------

export const handlers2d: Record<string, ToolHandler> = {
  ...spriteHandlers,
  ...project2dHandlers,
  ...spriteAnimHandlers,
  ...tilemapHandlers,
  ...physics2dHandlers,
  ...skeleton2dHandlers,
};
