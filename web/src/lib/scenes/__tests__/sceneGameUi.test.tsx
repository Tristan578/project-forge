// @vitest-environment jsdom
/** Game UI saved with the scene (#10557), through the real export handler and scene loads. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render } from '@testing-library/react';
import { UIPreviewRenderer } from '@/components/editor/ui-builder/UIPreviewRenderer';
import { UIRuntimeRenderer } from '@/components/editor/ui-builder/UIRuntimeRenderer';
import { handleTransformEvent } from '@/hooks/events/transformEvents';
import { SCENE_EXPORTED_EVENT, type SceneExportedDetail } from '@/lib/engine/sceneExportWire';
import { createCheckpoint, listCheckpoints, saveProjectScenes } from '@/lib/scenes/sceneManager';
import { setSceneDispatcher } from '@/stores/slices/sceneSlice';
import { createSceneTestStore } from '@/stores/slices/__tests__/sceneSliceTestStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import type { ScreenPreset, UITheme, WidgetType } from '@/stores/uiBuilderTypes';
import { foldGameUiIntoSceneJson, readGameUiFromSceneData, withGameUi } from '../sceneGameUi';
import { attachCheckpointEngine, projectFixture, sceneFixture } from './sceneFixture';

const ui = () => useUIBuilderStore.getState();
const screenNames = () => ui().screens.map((screen) => screen.name);
const THEME: UITheme = {
  primaryColor: '#111111', secondaryColor: '#222222', backgroundColor: '#333333', textColor: '#444444',
  fontFamily: 'Georgia', fontSize: 21, borderRadius: 7,
};
const PRESETS: ScreenPreset[] = ['blank', 'hud', 'main_menu', 'pause_menu', 'game_over', 'inventory', 'dialog'];
const WIDGETS: WidgetType[] = [
  'text', 'image', 'button', 'progress_bar', 'panel', 'grid', 'scroll_view', 'slider', 'toggle', 'minimap',
];
/** A scene as the engine exports it: `gameUi` is always null, whatever was loaded. */
const engineExport = (name: string) => ({ ...sceneFixture(name), gameUi: null });
const sceneWith = (gameUi: unknown) => ({ ...sceneFixture('Scene'), gameUi });

/** Author one of everything, with values that differ from every default. */
function authorEverything() {
  for (const preset of PRESETS) ui().createScreen(`From ${preset}`, preset);
  const all = ui().createScreen('All widgets');
  const ids = WIDGETS.map((type, index) => ui().addWidget(all, type, { x: index, y: index * 2 }));
  ui().updateScreen(all, {
    showOnStart: true, showOnKey: 'Escape', blockInput: true, zIndex: 9, backgroundColor: '#010203',
    transition: { type: 'fade', durationMs: 120, easing: 'linear' },
  });
  ui().updateWidgetStyle(all, ids[0], { padding: [1, 2, 3, 4], textShadow: '0 0 2px red', rotation: 15 });
  ui().updateWidget(all, ids[1], {
    anchor: 'bottom_right',
    constraints: { offsetX: 3, offsetY: -4, minWidth: 44, maxWidth: null, minHeight: 44, maxHeight: null },
  });
  const binding = { stateKey: 'score', direction: 'read' as const, transform: { type: 'multiply' as const, factor: 2 } };
  ui().setBinding(all, ids[0], 'binding', binding);
  // Bindings can be set on properties that have no default, and removed from ones that do.
  ui().setBinding(all, ids[2], 'label_text', binding);
  ui().removeBinding(all, ids[3], 'valueBinding');
  const button = ui().screens.at(-1)!.widgets[2];
  ui().updateWidget(all, ids[2], {
    config: { ...button.config, action: { type: 'show_screen', screenId: all }, hoverStyle: { color: '#abcdef' } },
  } as never);
  ui().updateWidget(all, ids[5], {
    config: { ...ui().screens.at(-1)!.widgets[5].config, cellTemplate: ui().screens.at(-1)!.widgets[0] },
  } as never);
  ui().reparentWidget(all, ids[0], ids[4]);
  ui().applyTheme(THEME);
}

/** Send an engine export through the editor's handler and return what the savers receive. */
function save(name = 'Scene'): string {
  let json = '';
  const receive = (event: Event) => { json = (event as CustomEvent<SceneExportedDetail>).detail.json; };
  window.addEventListener(SCENE_EXPORTED_EVENT, receive);
  handleTransformEvent('SCENE_EXPORTED', { json: JSON.stringify(engineExport(name)), name }, vi.fn(), vi.fn() as never);
  window.removeEventListener(SCENE_EXPORTED_EVENT, receive);
  return json;
}

let store: ReturnType<typeof createSceneTestStore>['store'];
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  store = createSceneTestStore().store;
  setSceneDispatcher(() => ({ success: true }));
  ui().clearAll();
});
afterEach(() => {
  setSceneDispatcher(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('saving and reopening', () => {
  it('brings back every screen, widget, binding and the theme', () => {
    authorEverything();
    const before = structuredClone(ui().serialize());
    const json = save();
    // The engine refuses a scene whose gameUi is not a string.
    expect(typeof JSON.parse(json).gameUi).toBe('string');
    for (const copy of [localStorage.getItem('forge:autosave'), sessionStorage.getItem('forge:scene-last-json')]) {
      expect(copy).toBe(json);
    }

    ui().clearAll();
    expect(store.getState().loadScene(json)).toBe(true);

    expect(ui().serialize()).toEqual(before);
    expect(ui().screens).toHaveLength(PRESETS.length + 1);
  });

  it('leaves a scene without game UI exactly as the engine wrote it', () => {
    expect(save()).toBe(JSON.stringify(engineExport('Scene')));
  });

  it('does not keep the last scene\'s UI when the next one has none', () => {
    ui().createScreen('Old');
    ui().applyTheme(THEME);
    store.getState().loadScene(JSON.stringify(engineExport('Next')));
    expect(ui().serialize()).toEqual({ version: 1, screens: [], globalTheme: null });

    ui().createScreen('Old');
    store.getState().newScene();
    expect(ui().screens).toEqual([]);
  });

  it('keeps the current UI when the engine refuses the new scene', () => {
    ui().createScreen('Current');
    setSceneDispatcher(() => ({ success: false, error: 'Refused' }));
    expect(store.getState().loadScene(JSON.stringify(sceneFixture('Other')))).toBe(false);
    expect(store.getState().newScene()).toBe(false);
    expect(screenNames()).toEqual(['Current']);
  });

  it('keeps screens added while the engine was still loading', () => {
    setSceneDispatcher(null);
    ui().createScreen('Saved');
    const scene = withGameUi(sceneFixture('Scene'), ui().serialize());
    store.getState().loadScene(JSON.stringify(scene), { deferUntilEngineAttaches: true });
    ui().createScreen('Added while loading');
    setSceneDispatcher(() => ({ success: true }));
    expect(screenNames()).toEqual(['Saved', 'Added while loading']);
  });
});

describe('checkpoints', () => {
  let engine: ReturnType<typeof attachCheckpointEngine>;
  beforeEach(() => {
    engine = attachCheckpointEngine(engineExport('Live'));
    saveProjectScenes(projectFixture('Saved'));
    // The real engine does not hand back the game UI it was given.
    const { getScene, setScene } = engine;
    window.addEventListener('forge:scene-loaded', () => setScene({ ...getScene(), gameUi: null } as never), { once: true });
  });

  it('records the UI and restores it', async () => {
    ui().createScreen('In the checkpoint');
    const checkpoint = await store.getState().createCheckpoint('Before');
    expect(listCheckpoints()).toHaveLength(1);
    ui().loadScreens(null);
    ui().createScreen('Made later');

    await expect(store.getState().restoreCheckpoint(checkpoint!.id)).resolves.toBe(true);
    expect(screenNames()).toEqual(['In the checkpoint']);
  });

  it('puts the current UI back when a restore fails after it replaced the scene', async () => {
    vi.useFakeTimers();
    ui().createScreen('Current');
    const { checkpoint } = createCheckpoint(projectFixture('Other'));
    engine.setMode('silent');
    const pending = store.getState().restoreCheckpoint(checkpoint.id);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(pending).resolves.toBe(false);
    expect(screenNames()).toEqual(['Current']);
  });
});

describe('scripts changing the UI in Play', () => {
  it('shows the change in the game but never saves it', () => {
    const screen = ui().createScreen('HUD');
    const text = ui().addWidget(screen, 'text');
    const before = structuredClone(ui().screens);

    ui().handleRuntimeScreenAction('show', 'HUD');
    ui().handleRuntimeWidgetAction({ action: 'set_text', screen: 'HUD', widget: text, text: 'Score: 37' });
    ui().handleRuntimeWidgetAction({ action: 'set_style', screen: 'HUD', widget: text, style: { color: '#ff0000' } });
    expect(render(<UIRuntimeRenderer />).getByText('Score: 37').textContent).toBe('Score: 37');
    expect(ui().screens).toEqual(before);
    expect(save()).not.toContain('Score: 37');

    ui().resetRuntimeScreens();
    expect(render(<UIRuntimeRenderer />, { container: document.createElement('div') }).container.innerHTML).toBe('');
  });
});

describe('unreadable game UI', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); });

  it.each([
    ['broken JSON', '{'], ['null', 'null'], ['a list', '[]'], ['no screens', '{}'], ['screens of the wrong type', '{"screens":"x"}'],
  ])('opens the scene without a UI: %s', (_name, gameUi) => {
    expect(readGameUiFromSceneData(sceneWith(gameUi))).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
  });

  it.each([[undefined], [null], [{ screens: [] }], [7]])('treats %j as no UI', (gameUi) => {
    expect(readGameUiFromSceneData(sceneWith(gameUi))).toBeNull();
    expect(readGameUiFromSceneData(gameUi)).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it('leaves out what has no id or type, repairs the rest, and can draw it', () => {
    const bad = { x: 'left', y: null, width: {}, style: { padding: 'wide', opacity: '1', color: 5 }, children: [1, 'a'] };
    const screens = [
      'nonsense', { name: 'No id' },
      {
        id: 's', name: 4, zIndex: '1', transition: 'fade', visible: 'yes',
        widgets: [
          null, { id: 'x', type: 'script' }, { id: 7, type: 'text' },
          ...WIDGETS.map((type) => ({ ...bad, id: type, type, config: 'none' })),
          ...WIDGETS.map((type) => ({ id: `${type}-bare`, type })),
        ],
      },
      { id: 't', widgets: 'none' },
    ];
    const read = readGameUiFromSceneData(sceneWith(JSON.stringify({ screens, globalTheme: { fontSize: 'big' } })))!;

    expect(read.screens.map((screen) => screen.id)).toEqual(['s', 't']);
    expect(read.screens[0]).toMatchObject({ name: 'Screen', zIndex: 0, visible: false, transition: { type: 'none' } });
    expect(read.screens[0].widgets).toHaveLength(WIDGETS.length * 2);
    expect(read.screens[0].widgets[0]).toMatchObject({
      x: 50, y: 50, width: 20, children: ['a'], config: { content: 'Text' },
      style: { padding: [0, 0, 0, 0], opacity: 1, color: '#ffffff' },
    });
    expect(read.globalTheme?.fontSize).toBe(16);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(() => render(<UIPreviewRenderer screen={read.screens[0]} />)).not.toThrow();
  });

  it('does not block a save when the scene cannot be parsed', () => {
    ui().createScreen('HUD');
    expect(foldGameUiIntoSceneJson('{broken', ui().serialize())).toBe('{broken');
    expect(foldGameUiIntoSceneJson('[]', ui().serialize())).toBe('[]');
  });
});
