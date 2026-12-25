// @vitest-environment jsdom
/** Game UI saved with the scene (#10557), through the real export handler and scene loads. */
import { widgetValue } from '@/lib/gameUi/widgetValues';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render } from '@testing-library/react';
import { UIPreviewRenderer } from '@/components/editor/ui-builder/UIPreviewRenderer';
import { DataBindingEditor } from '@/components/editor/ui-builder/DataBindingEditor';
import { createGameScreens } from '@/lib/gameUi/gameScreens';
import { WidgetPropertyPanel } from '@/components/editor/ui-builder/WidgetPropertyPanel';
import { WidgetStyleEditor } from '@/components/editor/ui-builder/WidgetStyleEditor';
import { handleTransformEvent } from '@/hooks/events/transformEvents';
import { SCENE_EXPORTED_EVENT, type SceneExportedDetail } from '@/lib/engine/sceneExportWire';
import { createCheckpoint, listCheckpoints, saveProjectScenes } from '@/lib/scenes/sceneManager';
import { useMusicArrangementStore } from '@/lib/music/arrangementStore';
import { recoveryProjectOpening } from '@/lib/storage/autoSave';
import { uiBuilderHandlers } from '@/lib/chat/handlers/uiBuilderHandlers';
import { dismissToast, showPersistentError } from '@/lib/toast';
import { useEditorStore } from '@/stores/editorStore';
import { setSceneDispatcher } from '@/stores/slices/sceneSlice';
import { createSceneTestStore } from '@/stores/slices/__tests__/sceneSliceTestStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import type { ScreenPreset, UITheme, WidgetType } from '@/stores/uiBuilderTypes';
import { foldGameUiIntoSceneJson, readGameUiFromSceneData, withGameUi } from '../sceneGameUi';
import { attachCheckpointEngine, projectFixture, sceneFixture } from './sceneFixture';

const idb = vi.hoisted(() => vi.fn(async (_key: string, _value: string) => true));
vi.mock('@/lib/storage/indexedDBFallback', () => ({
  saveToIndexedDB: idb, loadFromIndexedDB: vi.fn(), deleteFromIndexedDB: vi.fn(),
}));
vi.mock('@/lib/toast', async (original) => ({
  ...(await original<typeof import('@/lib/toast')>()), showPersistentError: vi.fn(), dismissToast: vi.fn(),
}));

const ui = () => useUIBuilderStore.getState();
const screenNames = () => ui().screens.map((screen) => screen.name);
const THEME: UITheme = {
  primaryColor: '#111111', secondaryColor: '#222222', backgroundColor: '#333333', textColor: '#444444',
  fontFamily: 'Georgia', fontSize: 21, borderRadius: 7,
};
const PRESETS: ScreenPreset[] = ['blank', 'hud', 'main_menu', 'pause_menu', 'victory', 'game_over', 'inventory', 'dialog'];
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

/** The engine reports that it has applied a scene. */
const loaded = () => handleTransformEvent('SCENE_LOADED', { name: 'Scene' }, vi.fn(), vi.fn() as never);

let store: ReturnType<typeof createSceneTestStore>['store'];
beforeEach(() => {
  vi.clearAllMocks();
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

  it('brings back what the AI tools write, in every form they accept', async () => {
    const run = async (name: string, args: Record<string, unknown>) => {
      const result = await uiBuilderHandlers[name](args, {} as never);
      expect(result).toMatchObject({ success: true });
      return result.result as { widgetId: string };
    };
    const screenId = ui().createScreen('By the AI');
    await run('update_ui_screen', { screenId, transition: { type: 'fade', durationMs: 90 } });
    const text = await run('add_ui_widget', { screenId, type: 'text', style: { fontWeight: 700, lineHeight: '1.5' } });
    await run('set_ui_binding', { screenId, widgetId: text.widgetId, property: 'content', stateKey: 'score' });
    await run('add_ui_widget', { screenId, type: 'button', config: { label: 5 } });
    // This bar has no `valueBinding`. Adding the default one would tie it to health.
    const bar = await run('add_ui_widget', { screenId, type: 'progress_bar', config: { max: 10 } });
    await run('set_ui_binding', { screenId, widgetId: bar.widgetId, property: 'value', stateKey: 'xp', transform: { type: 'format' } });
    const before = structuredClone(ui().serialize());
    expect(before.screens[0].transition).toEqual({ type: 'fade', durationMs: 90, easing: 'ease_out' });

    store.getState().loadScene(save());

    expect(ui().serialize()).toEqual(before);
    expect(widgetValue(ui().screens[0].widgets[0], (key) => (key === 'score' ? 7 : undefined))).toBe('7');
  });

  it.each([['0.5', '0.50'], [null, '1.00'], ['half', '1.00']])('can style a widget saved with opacity %j', (opacity, shown) => {
    const widgets = [{ id: 'w', type: 'text', style: { opacity } }];
    ui().loadScreens(readGameUiFromSceneData(sceneWith(JSON.stringify({ screens: [{ id: 's', widgets }] }))));
    ui().setActiveScreen('s');
    ui().selectWidget('w');
    expect(render(<WidgetStyleEditor />).container.textContent).toContain(shown);
  });

  it('keeps the music in every copy of the scene, as cloud saves do', () => {
    useMusicArrangementStore.getState().hydrate(null);
    useMusicArrangementStore.getState().addTrack('Theme tune');
    const json = save();
    expect(sessionStorage.getItem('forge:scene-last-json')).toBe(json);
    useMusicArrangementStore.getState().hydrate(null);
    store.getState().loadScene(json);
    expect(useMusicArrangementStore.getState().arrangement.tracks.map((track) => track.name)).toEqual(['Theme tune']);
    useMusicArrangementStore.getState().hydrate(null);
  });

  it('keeps fields and widget types that this version does not know', () => {
    const widget = { id: 'w', type: 'hologram', tooltip: 'Hi', style: { letterSpacing: 2, shadow: { x: 1 } }, config: { beam: null, colors: ['red'] } };
    const screens = [{ id: 's', cursor: 'none', widgets: [widget] }];
    const read = readGameUiFromSceneData(sceneWith(JSON.stringify({ screens })))!;
    expect(read.screens[0]).toMatchObject({ cursor: 'none', widgets: [widget] });
    expect(showPersistentError).not.toHaveBeenCalled();
  });

  it('puts a change made only in the UI into the recovery copy, but not while the game runs', () => {
    useEditorStore.setState({ projectId: 'p1', sceneModified: true, engineMode: 'play' });
    ui().createScreen('HUD');
    save();
    expect(idb).not.toHaveBeenCalled();

    useEditorStore.setState({ sceneModified: true, engineMode: 'edit' });
    const json = save('Level 1');
    useEditorStore.setState({ projectId: null });
    expect(idb).toHaveBeenCalledTimes(1);
    expect(idb.mock.calls[0][0]).toBe('forge:autosave:p1');
    expect(JSON.parse(idb.mock.calls[0][1])).toMatchObject({ sceneJson: json, sceneName: 'Level 1' });
    expect(json).toContain('HUD');
  });

  it('saves a theme that no screen uses yet', () => {
    ui().applyTheme(THEME);
    store.getState().loadScene(save());
    expect(ui().serialize()).toEqual({ version: 1, screens: [], globalTheme: THEME });
  });

  describe('recovery copies while a project opens', () => {
    /** The engine sends its graph after it has put a scene in place. */
    const graph = () => handleTransformEvent('SCENE_GRAPH_UPDATE', { nodes: {}, rootIds: [] }, vi.fn(), vi.fn() as never);
    const copies = () => idb.mock.calls.map((call) => JSON.parse(JSON.parse(call[1]).sceneJson));
    let exported: string;
    beforeEach(() => {
      vi.useFakeTimers();
      exported = 'Project';
      recoveryProjectOpening();
      useEditorStore.setState({ projectId: 'p1', engineMode: 'edit', saveScene: () => { save(exported); } });
      store.getState().loadScene(JSON.stringify(sceneFixture('Project')), { deferUntilEngineAttaches: true, projectSet: 'own' });
      loaded();
      graph();
    });
    afterEach(() => {
      vi.advanceTimersByTime(5_000);
      useEditorStore.setState({ projectId: null });
    });

    it('keeps none when nothing was edited, and one after the first edit', () => {
      vi.advanceTimersByTime(5_000);
      expect(useEditorStore.getState().sceneModified).toBe(false);
      expect(idb).not.toHaveBeenCalled();
      ui().createScreen('HUD');
      // The engine knows nothing about menus: `EditorLayout` marks the scene for them.
      useEditorStore.getState().setSceneModified(true);
      vi.advanceTimersByTime(5_000);
      expect(copies()).toHaveLength(1);
    });

    it('keeps UI edits made before the project has settled', () => {
      ui().createScreen('HUD');
      useEditorStore.getState().setSceneModified(true);
      vi.advanceTimersByTime(5_000);
      expect(copies()).toMatchObject([{ gameUi: expect.stringContaining('HUD') }]);
    });

    it('does not let steady edits put off the first export', () => {
      const saveScene = vi.fn();
      useEditorStore.setState({ saveScene });
      for (let i = 0; i < 5; i += 1) {
        vi.advanceTimersByTime(500);
        graph();
      }
      expect(saveScene).toHaveBeenCalledOnce();
    });

    it.each([
      ['a restored copy or an imported file', () => store.getState().loadScene(JSON.stringify(sceneFixture('Replacement')))],
      ['a new scene', () => store.getState().newScene()],
    ])('keeps %s, even straight after opening', (_name, replace) => {
      exported = 'Replacement';
      expect(replace()).toBe(true);
      loaded();
      graph();
      vi.advanceTimersByTime(5_000);
      expect(copies()).toMatchObject([{ metadata: { name: 'Replacement' } }]);
    });

    it('keeps a replacement when the project itself never loaded', () => {
      recoveryProjectOpening();
      exported = 'Replacement';
      store.getState().loadScene(JSON.stringify(sceneFixture('Replacement')));
      loaded();
      graph();
      vi.advanceTimersByTime(5_000);
      expect(copies()).toHaveLength(1);
    });
  });

  it('leaves a scene without game UI exactly as the engine wrote it', () => {
    expect(save()).toBe(JSON.stringify(engineExport('Scene')));
  });

  it('keeps the project\'s UI in a new scene and in a scene without any', () => {
    ui().createScreen('HUD');
    ui().applyTheme(THEME);
    const before = ui().serialize();
    store.getState().loadScene(JSON.stringify(engineExport('Next')));
    store.getState().newScene();
    expect(ui().serialize()).toEqual(before);
    // Nor can it be undone less far.
    expect(ui().undoStack.length).toBeGreaterThan(0);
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
    // They are not in the saved project, so the load must not mark it as unchanged.
    loaded();
    expect(useEditorStore.getState().sceneModified).toBe(true);
  });

  it('opens a scene as unchanged, whatever was edited before it', () => {
    ui().createScreen('Saved');
    ui().applyTheme(THEME);
    store.getState().loadScene(save());
    useEditorStore.setState({ sceneModified: true });
    loaded();
    expect(useEditorStore.getState().sceneModified).toBe(false);
    store.getState().newScene();
    loaded();
    expect(useEditorStore.getState().sceneModified).toBe(false);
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
    expect(screenNames()).toEqual(['Made later', 'In the checkpoint']);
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
    const game = createGameScreens(ui().screens, null, () => {});

    game.act('show', 'HUD');
    game.change({ action: 'set_text', screen: 'HUD', widget: text, text: 'Score: 37' });
    game.change({ action: 'set_style', screen: 'HUD', widget: text, style: { color: '#ff0000' } });
    expect(game.open()).toHaveLength(1);
    expect(game.override(screen, { id: text })).toEqual({ text: 'Score: 37', style: { color: '#ff0000' } });
    expect(ui().screens).toEqual(before);
    expect(save()).not.toContain('Score: 37');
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
    expect(showPersistentError).toHaveBeenCalledOnce();
  });

  it.each([[undefined], [null], [{ screens: [] }], [7]])('treats %j as no UI', (gameUi) => {
    expect(readGameUiFromSceneData(sceneWith(gameUi))).toBeNull();
    expect(readGameUiFromSceneData(gameUi)).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it('withdraws the message when a healthy scene is opened', () => {
    readGameUiFromSceneData(sceneWith('{'));
    expect(showPersistentError).toHaveBeenCalledOnce();
    vi.mocked(dismissToast).mockClear();
    readGameUiFromSceneData(sceneWith(null));
    readGameUiFromSceneData(sceneWith(null));
    expect(dismissToast).toHaveBeenCalledExactlyOnceWith('game-ui-unreadable');
  });

  it('refuses a UI nested so deeply that it could be loaded but never saved', () => {
    const nested = (depth: number) => `{"screens":[{"id":"s","widgets":[{"id":"w","type":"text","config":{"junk":${'['.repeat(depth)}${']'.repeat(depth)}}}]}]}`;
    expect(readGameUiFromSceneData(sceneWith(nested(50)))?.screens).toHaveLength(1);
    expect(readGameUiFromSceneData(sceneWith(nested(5_000)))).toBeNull();
    expect(showPersistentError).toHaveBeenCalledOnce();
  });

  it('can show a binding that was made to crash the editor', () => {
    const template = { toString: 1, valueOf: 1 };
    const binding = { stateKey: 'k', direction: template, transform: { type: 'format', template } };
    const widgets = [{ id: 'w', type: 'text', config: { binding, content: template } }];
    const read = readGameUiFromSceneData(sceneWith(JSON.stringify({ screens: [{ id: 's', widgets }] })))!;
    const { config } = read.screens[0].widgets[0] as unknown as { config: { binding: never } };
    expect(config).toMatchObject({ content: 'Text', binding: { stateKey: 'k', direction: 'read' } });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<DataBindingEditor screenId="s" widgetId="w" property="binding" binding={config.binding} />)).not.toThrow();
  });

  it('repairs settings of the wrong type, and the property panel can open each widget', () => {
    const bad = { a: 1 };
    const configs: Array<[WidgetType, object, object]> = [
      ['button', { action: null }, { action: { type: 'none' } }],
      ['button', { action: 5, label: bad, hoverStyle: 'x' }, { action: { type: 'none' }, label: 'Button', hoverStyle: { opacity: 0.8 } }],
      ['button', { label: 'No action' }, { label: 'No action' }],
      ['progress_bar', { valueBinding: bad, min: [], showLabel: 'yes' }, { valueBinding: { stateKey: 'health' }, min: 0, showLabel: false }],
      ['grid', { cellTemplate: { id: 1 }, itemBinding: 3 }, { cellTemplate: null, itemBinding: null }],
      ['text', { binding: 3, hasOwnProperty: 1 }, { binding: null }],
      ['minimap', { trackedEntityIds: ['a', 1, null], trackedEntityTags: 'x' }, { trackedEntityIds: ['a'], trackedEntityTags: [] }],
      ['image', { src: bad, alt: null }, { src: null, alt: '' }],
    ];
    const widgets = configs.map(([type, config], index) => ({ id: `w${index}`, type, config }));
    ui().loadScreens(readGameUiFromSceneData(sceneWith(JSON.stringify({ screens: [{ id: 's', widgets }] }))));
    ui().setActiveScreen('s');
    ui().screens[0].widgets.forEach((widget, index) => {
      expect(widget.config).toMatchObject(configs[index][2]);
      ui().selectWidget(widget.id);
      const { container, unmount } = render(<WidgetPropertyPanel />);
      expect(container.innerHTML).not.toBe('');
      unmount();
    });
  });

  it('leaves out what has no id or type, repairs the rest, and can draw it', () => {
    const bad = { x: 'left', y: null, width: {}, style: { padding: 'wide', opacity: {}, color: [] }, children: [1, 'a'] };
    const screens = [
      'nonsense', { name: 'No id' },
      {
        id: 's', name: 4, zIndex: '1', transition: 'fade', visible: 'yes',
        widgets: [
          null, { id: 'x' }, { id: 7, type: 'text' },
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
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('CSS', { supports: () => true });
    expect(() => render(<UIPreviewRenderer screen={read.screens[0]} onWidgetClick={() => {}} />)).not.toThrow();
    vi.unstubAllGlobals();
  });

  it('lets a save go ahead without the UI when it cannot be added, and says so', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    ui().createScreen('HUD');
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    ui().updateScreen(ui().screens[0].id, { loop } as never);
    expect(foldGameUiIntoSceneJson('{}', ui().serialize())).toBe('{}');
    expect(foldGameUiIntoSceneJson('{broken', ui().serialize())).toBe('{broken');
    expect(foldGameUiIntoSceneJson('[]', ui().serialize())).toBe('[]');
    expect(showPersistentError).toHaveBeenCalledTimes(3);
    // A later save that works withdraws the message.
    ui().loadScreens(null);
    ui().createScreen('HUD');
    foldGameUiIntoSceneJson('{}', ui().serialize());
    expect(dismissToast).toHaveBeenCalledWith('game-ui-not-saved');
  });
});
