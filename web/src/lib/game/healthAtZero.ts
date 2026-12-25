/** What happens to an object that has no health left, and with which start value. */
import type { HealthData } from '@/stores/slices/types';
import type { UIScreen } from '@/stores/uiBuilderTypes';

type Screens = readonly Pick<UIScreen, 'name' | 'showOnNoHealth' | 'sceneIds'>[];

const showsIn = ({ sceneIds }: Screens[number], sceneId: string | null) => !sceneIds || (sceneId !== null && sceneIds.includes(sceneId));
const gameOverScreen = (screens: Screens, sceneId: string | null) => screens.find((screen) => screen.showOnNoHealth && showsIn(screen, sceneId));

/**
 * Whether new health comes back at zero. Not that of the player in a scene with its own Game Over
 * screen, which would then never open.
 */
export const respawnsAtFirst = (isPlayer: boolean, screens: Screens, sceneId: string | null): boolean =>
  !isPlayer || gameOverScreen(screens, sceneId) === undefined;

/** One line for the author. */
export function healthAtZero(
  { respawnOnDeath, despawnOnDeath }: Pick<HealthData, 'respawnOnDeath' | 'despawnOnDeath'>, isPlayer: boolean, screens: Screens, sceneId: string | null,
): string {
  if (respawnOnDeath) return 'At 0 it comes back at Respawn Pt with full health.';
  if (!isPlayer) return despawnOnDeath ? 'At 0 it stays where it is. Objects that a spawner made are removed.' : 'At 0 it stays where it is.';
  const here = gameOverScreen(screens, sceneId);
  if (here) return `At 0 the player has lost, and your screen "${here.name}" opens.`;
  const elsewhere = screens.find(({ showOnNoHealth }) => showOnNoHealth);
  return elsewhere
    ? `At 0 the player has lost. Your screen "${elsewhere.name}" opens only in other scenes: see its Show in setting in the UI Builder.`
    : 'At 0 the player has lost. To show it, add a screen with the Game Over preset in the UI Builder.';
}
