/** Entry of the player's bundle. The host knows which sites may talk to the player. */
import { runPlayer } from './player';

// A failure here leaves the frame silent, and the page reports a player it cannot reach.
void fetch('/site-origins.json')
  .then((response) => response.json())
  .then((origins: unknown) => runPlayer(Array.isArray(origins) ? origins.filter((origin) => typeof origin === 'string') : []));
