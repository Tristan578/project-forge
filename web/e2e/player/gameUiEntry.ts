/** Runs a session and its renderer in a page of their own, for `game-ui.spec.ts`. */
import { createGameDialogue } from '@/lib/dialogue/gameDialogue';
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

function play(screens: UIScreen[], trees: object = {}) {
  const dialogue = createGameDialogue(JSON.stringify({ version: 1, trees }), (message) => problems.push(message));
  const session = createGameSession({
    send: () => ({ success: true }), ui: () => ({ ui: { screens }, sceneId: null }), scripts: () => null, dialogue,
    begin: () => {}, valueOfCollectible: () => 1, won: () => {}, frame: () => {}, report: (message) => problems.push(message), failed: () => {}, leave: () => {},
  });
  session.engineMode('play');
  const renderer = createUiRenderer({
    root: document.getElementById('ui')!, game, session,
    escape: (inMenu) => {
      if (!inMenu) game.focus();
      return !inMenu;
    },
  });
  return { session, renderer, dialogue };
}

/** The same screen as the UI builder draws it. */
function design(one: UIScreen) {
  const root = document.getElementById('ui')!;
  return createUiRenderer({
    root, game, escape: () => false, design: { select: () => {}, selected: () => null },
    session: {
      ui: () => ({
        screens: { open: () => [one], override: () => undefined, act: () => false, change: () => false, visible: () => ({}), version: () => 0 },
        state: { get: () => undefined },
      }),
      onChange: () => () => {}, conversation: () => null, write: () => false, press: () => false, report: () => {},
    },
  });
}

Object.assign(window, { gameUi: { design, play, screen, preset, createWidget, heard, problems } });

export type GameUi = {
  design: typeof design;
  play: typeof play; screen: typeof screen; preset: typeof preset; createWidget: typeof createWidget; heard: string[]; problems: string[];
};
