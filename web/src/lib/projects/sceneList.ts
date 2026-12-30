/**
 * The list of a project's scenes as the cloud stores it, and what the editor sends with a save
 * (#10600). Shared by the browser and the routes. See `specs/2026-12-23-project-scenes-in-the-cloud.md`.
 */

import { z } from 'zod';
import { SCENE_LIMITS } from './limits';

export const MAX_SCENE_NAME_LENGTH = 200;

export const zSceneVersion = z.string().regex(/^[0-9a-f]{64}$/);

const zItem = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  name: z.string().max(MAX_SCENE_NAME_LENGTH),
  isStart: z.boolean(),
  /** `null` for a scene that is still empty. The content of the open one is in the project's `sceneData`, too. */
  version: zSceneVersion.nullable(),
});

const listOf = (items: z.ZodArray<typeof zItem>) => items
  .refine((items) => new Set(items.map(({ id }) => id)).size === items.length, 'Two scenes have the same id')
  .refine((items) => items.filter(({ isStart }) => isStart).length === 1, 'Exactly one scene must be the start scene');

/** Scenes in order, as a save sends them. */
export const zSceneItems = listOf(z.array(zItem).min(1).max(SCENE_LIMITS.scenes, `A project can have at most ${SCENE_LIMITS.scenes} scenes`));

export type SceneItem = z.infer<typeof zItem>;

/** What `projects.scenes` holds. */
export const zProjectSceneList = z.object({
  /** The save that stored it, so that an editor recognises its own save when the answer got lost. */
  saveId: z.string(),
  /** The scene that `sceneData` held. Another one there means that a server from before has saved since. */
  openId: z.string(),
  /** `updatedAt` of the project at that save, in milliseconds. A later one means the same. */
  savedAt: z.number(),
  /** Without the limit: a server from before can have added a scene, and the project has to open all the same. */
  items: listOf(z.array(zItem).min(1)),
});

export type ProjectSceneList = z.infer<typeof zProjectSceneList>;

/** The stored list, or `null` for a project that has none yet. @throws On anything else, so that it is never taken for "none". */
export function readSceneList(stored: unknown): ProjectSceneList | null {
  return stored === null || stored === undefined ? null : zProjectSceneList.parse(stored);
}

/** A NUL character, or half of a character such as an emoji, in JSON text. The database refuses both. */
export const hasUnstorableText = (json: string): boolean => /(?<!\\)(?:\\\\)*\\u(?:0000|d[89a-f][0-9a-f]{2})/i.test(json);

/** The first `length` units of a name, without half a character at the end. */
export function cutName(name: string, length = MAX_SCENE_NAME_LENGTH): string {
  const cut = name.slice(0, length);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}
