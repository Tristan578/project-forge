/**
 * The list of a project's scenes as the cloud stores it, and what the editor sends with a save
 * (#10600). Shared by the browser and the routes. See `specs/2026-12-23-project-scenes-in-the-cloud.md`.
 */

import { z } from 'zod';

/** Vercel refuses a request above 4.5 MB. The rest is for the envelope. */
export const MAX_SAVE_BYTES = 4_400_000;
export const MAX_SCENE_NAME_LENGTH = 200;
const MAX_SCENES = 500;

export const zSceneVersion = z.string().regex(/^[0-9a-f]{64}$/);

const zItem = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  name: z.string().max(MAX_SCENE_NAME_LENGTH),
  isStart: z.boolean(),
  /** `null` for the open scene, whose content is the project's `sceneData`, and for an empty one. */
  version: zSceneVersion.nullable(),
});

/** Scenes in order. */
export const zSceneItems = z.array(zItem).min(1).max(MAX_SCENES)
  .refine((items) => new Set(items.map(({ id }) => id)).size === items.length, 'Two scenes have the same id')
  .refine((items) => items.filter(({ isStart }) => isStart).length === 1, 'Exactly one scene must be the start scene');

export type SceneItem = z.infer<typeof zItem>;

/** What `projects.scenes` holds. */
export const zProjectSceneList = z.object({
  /** The save that stored it, so that an editor recognises its own save when the answer got lost. */
  saveId: z.string(),
  items: zSceneItems,
});

export type ProjectSceneList = z.infer<typeof zProjectSceneList>;

/** The stored list, or `null` for a project that has none yet. @throws On anything else, so that it is never taken for "none". */
export function readSceneList(stored: unknown): ProjectSceneList | null {
  return stored === null || stored === undefined ? null : zProjectSceneList.parse(stored);
}
