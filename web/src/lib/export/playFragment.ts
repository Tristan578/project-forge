/**
 * The call that starts an exported game, the same in a single HTML file and in a ZIP. The
 * player is `src/player/exported/main.ts`, which both have as a script before this one.
 */

/** The player as text, on its own, so that the editor loads it only to export. */
export async function loadExportedPlayer(): Promise<string> {
  const { default: player } = await import('./exportedPlayer.bundle');
  if (player === '') throw new Error('The player for exported games is missing in this build (scripts/exported-player-loader.cjs).');
  return player;
}

export interface PlayFragmentOptions {
  /** All scenes of the game, the one that it starts with first. */
  scenes: readonly { id: string; name: string }[];
  /** A function that gets the scene at `index` of that list, which is never 0. Trusted code of ours. */
  loadLevel: string;
  /** Statements that load the engine and return its module. Trusted code of ours, never from a scene. */
  loadEngine: string;
  projectType?: '2d' | '3d' | undefined;
  /** Lower the quality on a phone. */
  reduceQuality: boolean;
}

/** Text of a creator cannot end the script that it stands in. */
const jsonInPage = (value: unknown): string => JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

/** An `await` expression that ends when the game plays, and throws when it cannot start. */
export function generatePlayFragment({ scenes, loadLevel, loadEngine, projectType, reduceQuality }: PlayFragmentOptions): string {
  return `await SpawnForgeGame.play({
  canvas: document.getElementById('game-canvas'),
  scene: window.__forgeSceneData,
  scenes: ${jsonInPage(scenes)},
  loadLevel: ${loadLevel},
  ${projectType === '2d' ? "projectType: '2d'," : ''}
  reduceQuality: ${reduceQuality},
  loadEngine: async () => {
${loadEngine}
  },
  // Only a performance capture has these hooks (perfHarnessFragment.ts).
  onSceneAccepted: () => { if (window.__forgePerfHooks) window.__forgePerfHooks.sceneLoad({ success: true }); },
  onEvent: (type, payload) => {
    if (type === 'SCENE_LOADED' && window.__forgePerfHooks) window.__forgePerfHooks.sceneApplied(payload.name);
  },
  onFrame: window.__forgePerfHooks ? (now) => window.__forgePerfHooks.frame(now) : undefined,
});`;
}
