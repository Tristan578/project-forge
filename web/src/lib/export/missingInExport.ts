/** What this game uses that an exported file cannot do, in words for its creator (#10756). */
import { showsInScene } from '@/lib/ui/screenScenes';
import type { UIScreen } from '@/stores/uiBuilderTypes';

export interface GameParts {
  /** The code of every script that is on, in all scenes of the game. */
  sources: readonly string[];
  /** Objects with a sound. */
  sounds: number;
  screens: readonly Pick<UIScreen, 'sceneIds' | 'showOnKey' | 'widgets'>[];
  sceneIds: readonly (string | null)[];
  /** Scenes that scripts open and the game does not have (`describeLeftOut`). */
  leftOut: readonly string[];
}

/** Calls that `src/player/playedGame.ts` refuses, and what the creator should know. */
const CALLS: [RegExp, string][] = [
  [/\bforge\s*\.\s*(?:ai|asset)\b/, 'Scripts cannot make or load new files with forge.ai or forge.asset, because that needs our servers.'],
  [/\bforge\s*\.\s*leaderboard\b/, 'Leaderboards do not work, because they need our servers.'],
  [/\bforge\s*\.\s*multiplayer\b/, 'Multiplayer does not work, because it needs our servers.'],
];

/** @returns One sentence for each part that will be missing. Empty when nothing is. */
export function missingInExport({ sources, sounds, screens, sceneIds, leftOut }: GameParts): string[] {
  const uses = (call: RegExp) => sources.some((source) => call.test(source));
  const own = screens.filter((screen) => sceneIds.some((sceneId) => showsInScene(screen, sceneId)));
  return [
    ...leftOut,
    ...(sounds > 0 || uses(/\bforge\s*\.\s*audio\b/) ? ['Sound and music do not play yet.'] : []),
    ...CALLS.flatMap(([call, text]) => (uses(call) ? [text] : [])),
    ...(own.some(({ widgets }) => widgets.some(({ type }) => type === 'minimap')) ? ['Minimaps do not show.'] : []),
    ...(own.some(({ showOnKey }) => showOnKey) ? ['Screens that open with a key do not open.'] : []),
  ];
}
