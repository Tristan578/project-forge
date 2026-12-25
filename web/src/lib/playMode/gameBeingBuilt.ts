/** Play has to wait while AI builds a game: what is made in a running game is gone after Stop (#10830). */
export const GAME_BEING_BUILT = 'Your game is being built. You can play it when it is ready.';

/** Also while the build waits for an answer. A plan that is not agreed to yet builds nothing. */
export function isGameBeingBuilt(state: { orchestratorStatus: string; pendingGate: unknown }): boolean {
  return state.orchestratorStatus === 'executing' || Boolean(state.pendingGate);
}
