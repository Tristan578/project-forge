/** In which scenes a UI screen shows (#10571). */

import type { UIScreen } from '@/stores/uiBuilderTypes';

/** Whether `screen` belongs in the scene with this id. A list that names no scene shows nowhere. */
export function showsInScene(screen: Pick<UIScreen, 'sceneIds'>, sceneId: string | null | undefined): boolean {
  return screen.sceneIds === null || (typeof sceneId === 'string' && screen.sceneIds.includes(sceneId));
}

/** The screens as they are when the game starts, before a script changes anything. */
export const screensAtStart = (screens: UIScreen[]): UIScreen[] =>
  screens.map((screen) => (screen.showOnStart && !screen.visible ? { ...screen, visible: true } : screen));

/** Screens that would show in no scene, because every scene they were set to is gone. */
export function screensWithoutScene<T extends Pick<UIScreen, 'sceneIds'>>(screens: T[], sceneIds: ReadonlySet<string>): T[] {
  return screens.filter((screen) => screen.sceneIds !== null && !screen.sceneIds.some((id) => sceneIds.has(id)));
}

/**
 * The screen that a script or button means by `target`: an id, or a name. Two screens can
 * have one name, and the one that shows in this scene comes first.
 */
export function findScreen<T extends Pick<UIScreen, 'id' | 'name' | 'sceneIds' | 'standsFor'>>(
  screens: readonly T[], target: string, sceneId: string | null | undefined,
): T | undefined {
  // Only where it shows: the author can have moved the second version to another scene.
  const second = screens.find((screen) => showsInScene(screen, sceneId) && screen.standsFor?.some((first) =>
    first.sceneId === (sceneId ?? null) && (first.id === target || first.name === target)));
  if (second) return second;
  const named = screens.filter(({ name }) => name === target);
  return screens.find(({ id }) => id === target) ?? named.find((screen) => showsInScene(screen, sceneId)) ?? named[0];
}
