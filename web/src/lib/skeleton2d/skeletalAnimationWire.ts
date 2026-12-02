/**
 * Where the browser's 2D skeletal animation shape and the engine's
 * `SkeletalAnimation2d` component meet (`engine/src/core/skeletal_animation2d.rs`).
 *
 * The only difference is the easing spelling: the store (and the MCP manifest)
 * say `ease_in`, the engine's `EasingType2d` serializes as `easeIn`. The engine's
 * `add_keyframe2d` arm reads an unknown easing as `linear`, so sending the store
 * spelling would quietly flatten every curve.
 *
 * The engine keeps ONE `SkeletalAnimation2d` per entity: `create_skeletal_animation2d`
 * inserts the component, replacing any clip already there, and a scene save writes
 * that one clip. The store mirrors that, so it never shows a clip the next reload
 * would drop (#10498).
 */

// Type-only, for the same RSC-boundary reason as `skeletonPayload.ts`.
import type { SkeletalAnimation2d, BoneKeyframe2d } from '@/stores/slices/types';

export type StoreEasing2d = BoneKeyframe2d['easing'];
export type EngineEasing2d = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'step';

const TO_ENGINE: Record<StoreEasing2d, EngineEasing2d> = {
  linear: 'linear',
  ease_in: 'easeIn',
  ease_out: 'easeOut',
  ease_in_out: 'easeInOut',
  step: 'step',
};

const FROM_ENGINE: Record<EngineEasing2d, StoreEasing2d> = {
  linear: 'linear',
  easeIn: 'ease_in',
  easeOut: 'ease_out',
  easeInOut: 'ease_in_out',
  step: 'step',
};

/** The engine's spelling of a store easing. */
export function toEngineEasing2d(easing: StoreEasing2d): EngineEasing2d {
  return TO_ENGINE[easing];
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parsePair(value: unknown): [number, number] | undefined {
  if (!Array.isArray(value) || value.length !== 2) return undefined;
  const [a, b] = value as unknown[];
  return isFiniteNumber(a) && isFiniteNumber(b) ? [a, b] : undefined;
}

function parseKeyframe(raw: unknown): BoneKeyframe2d | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const k = raw as Record<string, unknown>;
  if (!isFiniteNumber(k.time)) return null;
  const easing =
    typeof k.easing === 'string' && Object.hasOwn(FROM_ENGINE, k.easing)
      ? FROM_ENGINE[k.easing as EngineEasing2d]
      : 'linear';
  return {
    time: k.time,
    position: parsePair(k.position),
    rotation: isFiniteNumber(k.rotation) ? k.rotation : undefined,
    scale: parsePair(k.scale),
    easing,
  };
}

/**
 * Parse the engine's `SkeletalAnimation2d` (as `SKELETAL_ANIMATION2D_UPDATED`
 * carries it) into the store shape, or `null` when it is not one. A malformed
 * keyframe is skipped rather than failing the clip, so one bad entry cannot
 * hide every other keyframe from the inspector.
 */
export function parseSkeletalAnimationWire2d(raw: unknown): SkeletalAnimation2d | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const a = raw as Record<string, unknown>;
  if (typeof a.name !== 'string' || !isFiniteNumber(a.duration) || typeof a.looping !== 'boolean') {
    return null;
  }
  const tracks: Record<string, BoneKeyframe2d[]> = {};
  if (typeof a.tracks === 'object' && a.tracks !== null && !Array.isArray(a.tracks)) {
    for (const [bone, frames] of Object.entries(a.tracks as Record<string, unknown>)) {
      if (!Array.isArray(frames)) continue;
      const parsed = frames.map(parseKeyframe).filter((k): k is BoneKeyframe2d => k !== null);
      Object.defineProperty(tracks, bone, { value: parsed, enumerable: true, writable: true, configurable: true });
    }
  }
  return { name: a.name, duration: a.duration, looping: a.looping, tracks };
}
