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
