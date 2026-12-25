/** What this game uses that an exported file cannot do, in words for its creator (#10756). */
import { showsInScene } from '@/lib/ui/screenScenes';
import type { UIScreen } from '@/stores/uiBuilderTypes';

export interface GameParts {
  scripts: Record<string, { source: string; enabled: boolean }>;
  /** Objects with a sound. */
  sounds: number;
  conversations: number;
  screens: readonly Pick<UIScreen, 'sceneIds' | 'showOnKey' | 'widgets'>[];
  sceneId: string | null;
}

/** Calls that `src/player/playedGame.ts` refuses, and what the creator should know. */
const CALLS: [RegExp, string][] = [
  [/\bforge\s*\.\s*(?:ai|asset)\b/, 'Scripts cannot make or load new files with forge.ai or forge.asset, because that needs our servers.'],
  [/\bforge\s*\.\s*leaderboard\b/, 'Leaderboards do not work, because they need our servers.'],
  [/\bforge\s*\.\s*multiplayer\b/, 'Multiplayer does not work, because it needs our servers.'],
  [/\bforge\s*\.\s*scene\s*\.\s*load\b/, 'Players stay in this scene. Only one scene is exported.'],
];

/** @returns One sentence for each part that will be missing. Empty when nothing is. */
export function missingInExport({ scripts, sounds, conversations, screens, sceneId }: GameParts): string[] {
  const sources = Object.values(scripts).flatMap(({ enabled, source }) => (enabled ? [source] : []));
  const uses = (call: RegExp) => sources.some((source) => call.test(source));
  const own = screens.filter((screen) => showsInScene(screen, sceneId));
  return [
    ...(sounds > 0 || uses(/\bforge\s*\.\s*audio\b/) ? ['Sound and music do not play yet.'] : []),
    ...(conversations > 0 || uses(/\bforge\s*\.\s*dialogue\b/) ? ['Conversations do not show yet.'] : []),
    ...CALLS.flatMap(([call, text]) => (uses(call) ? [text] : [])),
    ...(own.some(({ widgets }) => widgets.some(({ type }) => type === 'minimap')) ? ['Minimaps do not show.'] : []),
    ...(own.some(({ showOnKey }) => showOnKey) ? ['Screens that open with a key do not open.'] : []),
  ];
}
