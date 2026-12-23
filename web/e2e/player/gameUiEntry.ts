/** Runs a session and its renderer in a page of their own, for `game-ui.spec.ts`. */
import { createGameSession } from '@/lib/gameSession/gameSession';
import { createUiRenderer } from '@/lib/gameUi/uiRenderer';
import { createPresetWidgets, createWidget, PRESET_SCREENS } from '@/stores/uiBuilderPresets';
import type { ScreenPreset, UIScreen } from '@/stores/uiBuilderTypes';

const game = document.querySelector('canvas')!;
/** What reached the game, as `type key`. */
const heard: string[] = [];
for (const type of ['keydown', 'pointerdown', 'blur'] as const) {
  game.addEventListener(type, (event) => heard.push([type, (event as KeyboardEvent).code].filter(Boolean).join(' ')));
}
const problems: string[] = [];

const screen = (id: string, extra: Partial<UIScreen>): UIScreen => ({
  id, name: id, widgets: [], visible: false, showOnStart: false, showOnKey: null,
  transition: { type: 'none', durationMs: 0, easing: 'linear' }, zIndex: 0, backgroundColor: 'transparent', blockInput: false, sceneIds: null, ...extra,
});
const preset = (kind: ScreenPreset) => screen(kind, { widgets: createPresetWidgets(kind, kind), ...PRESET_SCREENS[kind] });

function play(screens: UIScreen[]) {
  const session = createGameSession({
    send: () => ({ success: true }), ui: () => ({ ui: { screens }, sceneId: null }), scripts: () => null,
    begin: () => {}, won: () => {}, frame: () => {}, report: (message) => problems.push(message), failed: () => {}, leave: () => {},
  });
  session.engineMode('play');
  const renderer = createUiRenderer({
    root: document.getElementById('ui')!, game, session,
    escape: (inMenu) => {
      if (!inMenu) game.focus();
      return !inMenu;
    },
  });
  return { session, renderer };
}

Object.assign(window, { gameUi: { play, screen, preset, createWidget, heard, problems } });

export type GameUi = {
  play: typeof play; screen: typeof screen; preset: typeof preset; createWidget: typeof createWidget; heard: string[]; problems: string[];
};
