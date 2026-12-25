/**
 * An enemy touched the player: the whole game starts again, coins and all, with a sign that
 * says so (#10667). The engine itself only puts the player back.
 */
import { useEditorStore } from '@/stores/editorStore';
import { ownEntry } from '@/lib/chat/handlers/types';
import { waitForEngineFrame } from '@/lib/game-creation/executors/engineDispatch';
import { showPersistentError } from '@/lib/toast';

/** Dying sooner than this is not the player's fault: the enemy stands where the player starts. */
const TOO_SOON_MS = 2000;
const SIGN_MS = 2500;
const MAX_WAITS = 120;

let startedAt = 0;

/** Play has started, or goes on after a pause. Only the first counts. */
export function notePlayStarted(): void {
  if (startedAt === 0) startedAt = performance.now();
}
export function notePlayStopped(): void {
  startedAt = 0;
}

/** Only games made of the simple parts. One with a checkpoint has its own idea of going on. */
function startsAgain(entityId: string): boolean {
  const { allGameComponents, sceneGraph, gameWon, startingAgain, engineMode } = useEditorStore.getState();
  if (gameWon || startingAgain || engineMode !== 'play') return false;
  const own = ownEntry(allGameComponents, entityId) ?? [];
  const present = Object.keys(sceneGraph.nodes).map((id) => ownEntry(allGameComponents, id) ?? []);
  const has = (list: typeof own, type: (typeof own)[number]['type']) => list.some((component) => component.type === type);
  return has(own, 'characterController')
    && own.some((component) => component.type === 'health' && component.health.respawnOnDeath)
    && present.some((list) => has(list, 'damageZone') && has(list, 'follower'))
    && !present.some((list) => has(list, 'checkpoint'));
}

export async function handleDeath(entityId: string | null): Promise<void> {
  if (!entityId || !startsAgain(entityId)) return;
  const store = useEditorStore.getState();
  if (performance.now() - startedAt < TOO_SOON_MS) {
    store.stop();
    showPersistentError(
      'An enemy stands so close to the player that the game ends at once. Move the enemy further away.',
      { id: 'enemy-too-close' },
    );
    return;
  }
  store.setStartingAgain(true);
  store.stop();
  for (let waits = 0; waits < MAX_WAITS && useEditorStore.getState().engineMode !== 'edit'; waits += 1) {
    await waitForEngineFrame();
  }
  if (useEditorStore.getState().engineMode === 'edit') {
    await waitForEngineFrame();
    useEditorStore.getState().play();
  }
  setTimeout(() => useEditorStore.getState().setStartingAgain(false), SIGN_MS);
}
