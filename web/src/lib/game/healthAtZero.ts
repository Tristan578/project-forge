/** What happens to an object that has no health left, and with which start value. */
import type { HealthData } from '@/stores/slices/types';
import type { UIScreen } from '@/stores/uiBuilderTypes';

type Screens = readonly Pick<UIScreen, 'name' | 'showOnNoHealth'>[];

const gameOverScreen = (screens: Screens) => screens.find(({ showOnNoHealth }) => showOnNoHealth);

/** Whether new health comes back at zero. Not in a game with its own Game Over screen, which would then never open. */
export const respawnsAtFirst = (screens: Screens): boolean => gameOverScreen(screens) === undefined;

/** One line for the author. */
export function healthAtZero({ respawnOnDeath, despawnOnDeath }: Pick<HealthData, 'respawnOnDeath' | 'despawnOnDeath'>, isPlayer: boolean, screens: Screens): string {
  if (respawnOnDeath) return 'At 0 it comes back at Respawn Pt with full health.';
  if (!isPlayer) return despawnOnDeath ? 'At 0 it stays where it is. Objects that a spawner made are removed.' : 'At 0 it stays where it is.';
  const screen = gameOverScreen(screens);
  return screen ? `At 0 the player has lost, and your screen "${screen.name}" opens.` : 'At 0 the player has lost. To show it, add a screen with the Game Over preset in the UI Builder.';
}
