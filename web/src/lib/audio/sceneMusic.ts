/**
 * The segments of the music in the scene file (#10679). The engine drops the key, so the
 * editor puts it back into each save.
 */
import { z } from 'zod';
import type { AudioSlice } from '@/stores/slices/audioSlice';

export type SceneMusic = Pick<AudioSlice, 'musicSegments' | 'currentMusicSegment' | 'adaptiveMusicIntensity'>;

export const zStem = z.object({
  name: z.string(),
  assetId: z.string(),
  baseVolume: z.number().optional(),
  intensityRange: z.tuple([z.number(), z.number()]).optional(),
});

export const zSegments = z.array(z.object({ name: z.string().min(1), stems: z.array(zStem).min(1) })).min(1)
  .refine((segments) => new Set(segments.map(({ name }) => name)).size === segments.length, 'Each segment needs a name of its own');

const zMusic = z.object({ segments: zSegments, segment: z.string(), intensity: z.number().min(0).max(1) });

/** @param scene From anywhere. Music that makes no sense is read as none. */
export function readSceneMusic(scene: unknown): SceneMusic {
  const music = z.object({ musicSegments: zMusic }).safeParse(scene).data?.musicSegments;
  if (!music) return { musicSegments: [], currentMusicSegment: '', adaptiveMusicIntensity: 0 };
  const current = music.segments.find(({ name }) => name === music.segment) ?? music.segments[0];
  return { musicSegments: music.segments, currentMusicSegment: current.name, adaptiveMusicIntensity: music.intensity };
}

/** The scene with its music, or as it is when it has none. */
export function withSceneMusic<T extends object>(scene: T, music: SceneMusic): T {
  if (music.musicSegments.length === 0) return scene;
  return {
    ...scene,
    musicSegments: { segments: music.musicSegments, segment: music.currentMusicSegment, intensity: music.adaptiveMusicIntensity },
  };
}

export function foldMusicIntoSceneJson(json: string, music: SceneMusic): string {
  if (music.musicSegments.length === 0) return json;
  try {
    return JSON.stringify(withSceneMusic(JSON.parse(json) as object, music));
  } catch {
    return json;
  }
}
