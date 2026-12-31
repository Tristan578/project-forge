/**
 * Animation slice - manages 3D skeletal animation, keyframe clips, and 2D skeletal animation.
 */

import { StateCreator } from 'zustand';
import { buildCreateSkeleton2dPayload } from '@/lib/skeleton2d/skeletonPayload';
import type { AnimationPlaybackState, AnimationClipData, SkeletonData2d, SkeletalAnimation2d } from './types';

export interface AnimationSlice {
  primaryAnimation: AnimationPlaybackState | null;
  primaryAnimationClip: AnimationClipData | null;
  skeletons2d: Record<string, SkeletonData2d>;
  skeletalAnimations2d: Record<string, SkeletalAnimation2d[]>;
  selectedBone: string | null;

  playAnimation: (entityId: string, clipName: string, crossfadeSecs?: number) => void;
  pauseAnimation: (entityId: string) => void;
  resumeAnimation: (entityId: string) => void;
  stopAnimation: (entityId: string) => void;
  seekAnimation: (entityId: string, timeSecs: number) => void;
  setAnimationSpeed: (entityId: string, speed: number) => void;
  setAnimationLoop: (entityId: string, looping: boolean) => void;
  setAnimationBlendWeight: (entityId: string, clipName: string, weight: number) => void;
  setClipSpeed: (entityId: string, clipName: string, speed: number) => void;
  setEntityAnimation: (entityId: string, state: AnimationPlaybackState | null) => void;
  setPrimaryAnimation: (state: AnimationPlaybackState | null) => void;
  createAnimationClip: (entityId: string, duration?: number, playMode?: string) => void;
  addClipKeyframe: (entityId: string, target: string, time: number, value: number, interpolation?: string) => void;
  removeClipKeyframe: (entityId: string, target: string, time: number) => void;
  updateClipKeyframe: (entityId: string, target: string, time: number, value?: number, interpolation?: string, newTime?: number) => void;
  setClipProperty: (entityId: string, duration?: number, playMode?: string, speed?: number, autoplay?: boolean) => void;
  previewClip: (entityId: string, action: 'play' | 'stop' | 'seek', seekTime?: number) => void;
  removeAnimationClip: (entityId: string) => void;
  setSkeleton2d: (entityId: string, data: SkeletonData2d) => void;
  /**
   * State-only mirror of what the engine reports. `setSkeleton2d` dispatches
   * `create_skeleton2d`, so driving it from an inbound event handler echoes a
   * full-replace command straight back at the engine that just described the
   * rig — and a full replace built from a misread payload destroys it.
   */
  applySkeleton2dFromEngine: (entityId: string, data: SkeletonData2d) => void;
  /**
   * State-only mirror of an engine `SKELETON2D_REMOVED`. Dispatches nothing —
   * `removeSkeleton2d` sends `remove_skeleton_2d` back, which would echo a
   * removal command at the engine that just reported one.
   */
  applySkeleton2dRemovedFromEngine: (entityId: string) => void;
  removeSkeleton2d: (entityId: string) => void;
  setSkeletalAnimations2d: (entityId: string, animations: SkeletalAnimation2d[]) => void;
  /** Play a bone clip of a 2D skeleton. `playAnimation` is for the clips of a 3D model. */
  playSkeletalAnimation2d: (entityId: string, animationName: string) => void;
  /**
   * State-only mirror of the clip the engine reports (`SKELETAL_ANIMATION2D_UPDATED`).
   * The engine keeps one clip per entity, so this replaces the entity's list.
   */
  applySkeletalAnimation2dFromEngine: (entityId: string, animation: SkeletalAnimation2d) => void;
  /** State-only: the engine reports the entity no longer holds a clip. */
  applySkeletalAnimation2dRemovedFromEngine: (entityId: string) => void;
  setSelectedBone: (boneName: string | null) => void;
}

let dispatchCommand: ((command: string, payload: unknown) => void) | null = null;

export function setAnimationDispatcher(dispatcher: (command: string, payload: unknown) => void): void {
  dispatchCommand = dispatcher;
}

export const createAnimationSlice: StateCreator<AnimationSlice, [], [], AnimationSlice> = (set) => ({
  primaryAnimation: null,
  primaryAnimationClip: null,
  skeletons2d: {},
  skeletalAnimations2d: {},
  selectedBone: null,

  playAnimation: (entityId, clipName, crossfadeSecs) => {
    if (dispatchCommand) dispatchCommand('play_animation', { entityId, clipName, crossfadeSecs });
  },
  pauseAnimation: (entityId) => {
    if (dispatchCommand) dispatchCommand('pause_animation', { entityId });
  },
  resumeAnimation: (entityId) => {
    if (dispatchCommand) dispatchCommand('resume_animation', { entityId });
  },
  stopAnimation: (entityId) => {
    if (dispatchCommand) dispatchCommand('stop_animation', { entityId });
  },
  seekAnimation: (entityId, timeSecs) => {
    if (dispatchCommand) dispatchCommand('seek_animation', { entityId, timeSecs });
  },
  setAnimationSpeed: (entityId, speed) => {
    if (dispatchCommand) dispatchCommand('set_animation_speed', { entityId, speed });
  },
  setAnimationLoop: (entityId, looping) => {
    if (dispatchCommand) dispatchCommand('set_animation_loop', { entityId, looping });
  },
  setAnimationBlendWeight: (entityId, clipName, weight) => {
    if (dispatchCommand) dispatchCommand('set_animation_blend_weight', { entityId, clipName, weight });
  },
  setClipSpeed: (entityId, clipName, speed) => {
    if (dispatchCommand) dispatchCommand('set_clip_speed', { entityId, clipName, speed });
  },
  setEntityAnimation: (_entityId, state) => set({ primaryAnimation: state }),
  setPrimaryAnimation: (state) => set({ primaryAnimation: state }),
  createAnimationClip: (entityId, duration, playMode) => {
    if (dispatchCommand) dispatchCommand('create_animation_clip', { entityId, duration, playMode });
  },
  addClipKeyframe: (entityId, target, time, value, interpolation) => {
    if (dispatchCommand) dispatchCommand('add_clip_keyframe', { entityId, target, time, value, interpolation });
  },
  removeClipKeyframe: (entityId, target, time) => {
    if (dispatchCommand) dispatchCommand('remove_clip_keyframe', { entityId, target, time });
  },
  updateClipKeyframe: (entityId, target, time, value, interpolation, newTime) => {
    if (dispatchCommand) dispatchCommand('update_clip_keyframe', { entityId, target, time, value, interpolation, newTime });
  },
  setClipProperty: (entityId, duration, playMode, speed, autoplay) => {
    if (dispatchCommand) dispatchCommand('set_clip_property', { entityId, duration, playMode, speed, autoplay });
  },
  previewClip: (entityId, action, seekTime) => {
    if (dispatchCommand) dispatchCommand('preview_clip', { entityId, action, seekTime });
  },
  removeAnimationClip: (entityId) => {
    if (dispatchCommand) dispatchCommand('remove_animation_clip', { entityId });
  },
  setSkeleton2d: (entityId, data) => {
    set(state => ({ skeletons2d: { ...state.skeletons2d, [entityId]: data } }));
    // The engine spells this `create_skeleton2d` (no underscore before the 2d), reads
    // the data NESTED under `skeletonData`, and does NOT accept the store's shape:
    // `local_position` is `[f32; 3]`, `target_entity_id` is a `String`, and
    // `AttachmentData` is a tagged enum with no optional fields. Any one of those is a
    // hard `Invalid skeletonData` reject that loses the whole rig, so the payload is
    // built by `buildCreateSkeleton2dPayload` rather than passed through.
    if (dispatchCommand) {
      // A store action has no result channel, so a bounded IK chain would otherwise
      // reach the engine at a length the inspector never showed. The console is the
      // only channel available here; the callers that have a better one pass their
      // own collector to `buildCreateSkeleton2dPayload`.
      const warnings: string[] = [];
      const payload = buildCreateSkeleton2dPayload(entityId, data, warnings);
      for (const warning of warnings) {
        console.warn(`[skeleton2d] ${warning}`);
      }
      dispatchCommand('create_skeleton2d', payload);
    }
  },
  applySkeleton2dFromEngine: (entityId, data) => {
    set(state => ({ skeletons2d: { ...state.skeletons2d, [entityId]: data } }));
  },

  applySkeleton2dRemovedFromEngine: (entityId) => {
    set(state => {
      if (!Object.hasOwn(state.skeletons2d, entityId)) return {};
      const { [entityId]: _removed, ...rest } = state.skeletons2d;
      return { skeletons2d: rest };
    });
  },
  removeSkeleton2d: (entityId) => {
    set(state => {
      const { [entityId]: _, ...rest } = state.skeletons2d;
      return { skeletons2d: rest };
    });
    if (dispatchCommand) dispatchCommand('remove_skeleton_2d', { entityId });
  },
  setSkeletalAnimations2d: (entityId, animations) => {
    set(state => ({ skeletalAnimations2d: { ...state.skeletalAnimations2d, [entityId]: animations } }));
  },
  playSkeletalAnimation2d: (entityId, animationName) => {
    if (dispatchCommand) dispatchCommand('play_skeletal_animation2d', { entityId, animationName });
  },
  applySkeletalAnimation2dFromEngine: (entityId, animation) => {
    set(state => ({ skeletalAnimations2d: { ...state.skeletalAnimations2d, [entityId]: [animation] } }));
  },
  applySkeletalAnimation2dRemovedFromEngine: (entityId) => {
    set(state => {
      if (!Object.hasOwn(state.skeletalAnimations2d, entityId)) return {};
      const { [entityId]: _removed, ...rest } = state.skeletalAnimations2d;
      return { skeletalAnimations2d: rest };
    });
  },
  setSelectedBone: (boneName) => set({ selectedBone: boneName }),
});
