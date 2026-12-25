// @vitest-environment jsdom
/** Sprite animation and tilesets shown after a scene load (#10559), through the real store. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SpriteAnimationInspector } from '@/components/editor/SpriteAnimationInspector';
import { TilesetPanel } from '@/components/editor/TilesetPanel';
import { handleSpriteEvent } from '@/hooks/events/spriteEvents';
import { handleTransformEvent } from '@/hooks/events/transformEvents';
import type { GameSession } from '@/lib/gameSession/gameSession';
import { setRunningSession } from '@/lib/gameSession/runningSession';
import { createCheckpoint, saveProjectScenes } from '@/lib/scenes/sceneManager';
import { handleLocalScriptCommand } from '@/lib/scripting/localScriptCommands';
import wire from '@/lib/sprite/__tests__/spriteAnimationWire.fixture.json';
import { useEditorStore } from '@/stores/editorStore';
import { setSceneDispatcher } from '@/stores/slices/sceneSlice';
import { setSpriteDispatcher } from '@/stores/slices/spriteSlice';
import { attachCheckpointEngine, projectFixture, sceneFixture } from './sceneFixture';

const store = () => useEditorStore.getState();

/** A scene as the engine saves it, with an animated entity and a tileset. */
const animatedScene = (entityId: string) => ({
  ...sceneFixture('Scene'),
  entities: [{
    entityId, entityType: 'sprite', name: entityId, visible: true, parentId: null,
    transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
    materialData: null, lightData: null, physicsData: null, physicsEnabled: false,
    spriteSheetData: wire.gridSheet, spriteAnimatorData: wire.animator, animationStateMachineData: wire.stateMachine,
  }],
  tilesets: { 'dungeon-atlas': wire.tileset },
}) as unknown as ReturnType<typeof sceneFixture>;

const load = (scene: unknown) => store().loadScene(JSON.stringify(scene));
const shownEntities = () => {
  const { spriteSheets, spriteAnimators, animationStateMachines } = store();
  return [spriteSheets, spriteAnimators, animationStateMachines].map((entries) => Object.keys(entries));
};
const of = (...ids: string[]) => [ids, ids, ids];

const dispatch = vi.fn((_command: string, _payload: unknown) => ({ success: true }));

beforeEach(() => {
  localStorage.clear();
  dispatch.mockClear();
  setSceneDispatcher(dispatch);
  setSpriteDispatcher(dispatch);
  store().newScene();
  useEditorStore.setState({ engineMode: 'edit' });
  dispatch.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setSceneDispatcher(null);
  setSpriteDispatcher(null);
});

describe('opening a scene', () => {
  it('shows the saved values in the panels and sends nothing back to the engine', () => {
    expect(load(animatedScene('hero'))).toBe(true);
    expect(dispatch.mock.calls.map(([command]) => command)).toEqual(['load_scene']);

    useEditorStore.setState({ primaryId: 'hero' });
    render(<SpriteAnimationInspector />);
    expect(screen.getByText('Asset: hero-sheet')).toBeTruthy();
    expect(screen.getByText('Mode: Grid (4x2)')).toBeTruthy();
    expect(screen.getByText('Speed: 1.50x')).toBeTruthy();
    expect((screen.getByLabelText('Current Clip') as HTMLSelectElement).value).toBe('run');
    expect(screen.getByText(/standing → running \(speed greater 0.5\)/)).toBeTruthy();

    store().setActiveTileset('dungeon-atlas');
    render(<TilesetPanel />);
    expect(screen.getByRole('option', { name: 'Dungeon' })).toBeTruthy();
    expect(screen.getAllByTitle(/^Tile \d+$/)).toHaveLength(32);
  });

  it('drops the entries of the scene that was open before', () => {
    load(animatedScene('hero'));
    store().setActiveTileset('dungeon-atlas');
    load({ ...animatedScene('boss'), tilesets: undefined });
    expect(shownEntities()).toEqual(of('boss'));
    expect(store().tilesets).toEqual({});
    expect(store().activeTilesetId).toBeNull();
    store().newScene();
    expect(shownEntities()).toEqual(of());
  });

  it('keeps the entries when the engine refuses the scene', () => {
    load(animatedScene('hero'));
    dispatch.mockReturnValueOnce({ success: false });
    expect(load(animatedScene('boss'))).toBe(false);
    expect(shownEntities()).toEqual(of('hero'));
  });

  it('fills them when a scene that waited for the engine is loaded', () => {
    setSceneDispatcher(null);
    store().loadScene(JSON.stringify(animatedScene('hero')), { deferUntilEngineAttaches: true });
    setSceneDispatcher(dispatch);
    expect(shownEntities()).toEqual(of('hero'));
  });
});

describe('Play', () => {
  const report = (type: string, data: Record<string, unknown>) =>
    [handleTransformEvent, handleSpriteEvent].some((handle) =>
      handle(type, data, useEditorStore.setState as never, useEditorStore.getState as never));
  const script = (command: string, payload: Record<string, unknown>) =>
    handleLocalScriptCommand(command, { entityId: 'hero', ...payload }, store);

  it('gives the panel the authored values back on Stop, so the next edit does not save a script\'s', () => {
    load(animatedScene('hero'));
    const authored = [store().spriteAnimators, store().animationStateMachines, store().spriteSheets];
    report('ENGINE_MODE_CHANGED', { mode: 'play' });
    script('play_sprite_animation', { clipName: 'idle' });
    script('set_sprite_anim_speed', { speed: 9 });
    script('set_sprite_anim_param', { paramName: 'speed', value: 7 });
    expect(store().spriteAnimators.hero).toMatchObject({ currentClip: 'idle', speed: 9 });
    expect(store().animationStateMachines.hero.parameters.speed.value).toBe(7);
    report('ENGINE_MODE_CHANGED', { mode: 'paused' });
    report('ENGINE_MODE_CHANGED', { mode: 'play' });

    report('ENGINE_MODE_CHANGED', { mode: 'edit' });
    script('play_sprite_animation', { clipName: 'idle' });
    expect([store().spriteAnimators, store().animationStateMachines, store().spriteSheets]).toEqual(authored);

    dispatch.mockClear();
    useEditorStore.setState({ primaryId: 'hero' });
    render(<SpriteAnimationInspector />);
    fireEvent.change(screen.getByRole('slider'), { target: { value: '2' } });
    expect(dispatch).toHaveBeenCalledWith('set_sprite_animator', expect.objectContaining({ currentClip: 'run', speed: 2 }));
  });

  // The engine goes through Edit then, and the editor does not (#10649).
  it('gives a game that starts again the authored values, and still has them on Stop', () => {
    load(animatedScene('hero'));
    const isRestarting = vi.fn(() => false);
    setRunningSession({ isRestarting, engineMode: vi.fn(() => true) } as unknown as GameSession);
    report('ENGINE_MODE_CHANGED', { mode: 'play' });
    script('set_sprite_anim_speed', { speed: 9 });
    isRestarting.mockReturnValue(true);
    report('ENGINE_MODE_CHANGED', { mode: 'edit' });
    expect(store()).toMatchObject({ engineMode: 'play', spriteAnimators: { hero: { speed: 1.5 } } });
    report('ENGINE_MODE_CHANGED', { mode: 'play' });
    isRestarting.mockReturnValue(false);
    script('set_sprite_anim_speed', { speed: 7 });
    expect(store().spriteAnimators.hero.speed).toBe(7);
    setRunningSession(null);
    report('ENGINE_MODE_CHANGED', { mode: 'edit' });
    expect(store()).toMatchObject({ engineMode: 'edit', spriteAnimators: { hero: { speed: 1.5 } } });
  });

  // The engine goes back to that scene, too (#10615).
  it('goes back to the scene that was opened during the game on Stop', () => {
    load(animatedScene('hero'));
    report('ENGINE_MODE_CHANGED', { mode: 'play' });
    load(animatedScene('boss'));
    report('ENGINE_MODE_CHANGED', { mode: 'edit' });
    expect(shownEntities()).toEqual(of('boss'));
  });

  it('forgets the entries of an object that is deleted', () => {
    load(animatedScene('hero'));
    report('SCENE_LOADED', {});
    const graph = (ids: string[]) => ({
      nodes: Object.fromEntries(ids.map((id) => [id, { entityId: id, name: id, parentId: null, children: [], components: [], visible: true }])),
      rootIds: ids,
    });
    report('SCENE_GRAPH_UPDATE', graph(['hero']));
    report('SCENE_GRAPH_UPDATE', graph([]));
    expect(shownEntities()).toEqual(of());
  });

  it('sends a parameter on its own, and forgets a fired trigger', () => {
    load(animatedScene('hero'));
    report('ENGINE_MODE_CHANGED', { mode: 'play' });
    dispatch.mockClear();
    script('set_sprite_anim_param', { paramName: 'go', value: true });
    script('set_sprite_anim_param', { paramName: 'speed', value: 3 });
    expect(dispatch.mock.calls).toEqual([
      ['set_animation_param', { entityId: 'hero', name: 'go', param: { type: 'trigger', value: true } }],
      ['set_animation_param', { entityId: 'hero', name: 'speed', param: { type: 'float', value: 3 } }],
    ]);
    expect(store().animationStateMachines.hero.parameters.go).toEqual({ type: 'trigger', value: false });
    report('ENGINE_MODE_CHANGED', { mode: 'edit' });
  });

  it('keeps the old value of a parameter when the engine refuses the new one', () => {
    load(animatedScene('hero'));
    dispatch.mockReturnValueOnce({ success: false });
    expect(store().setAnimationParam('hero', 'speed', { type: 'float', value: 1e39 })).toBe(false);
    expect(store().animationStateMachines.hero.parameters.speed.value).toBe(0.5);
  });

  it('can inspect and script a copy that the engine reports', () => {
    load(animatedScene('hero'));
    report('SPRITE_ANIMATION_CHANGED', {
      entityId: 'copy', spriteSheetData: wire.gridSheet, spriteAnimatorData: wire.animator, animationStateMachineData: wire.stateMachine,
    });
    expect(shownEntities()).toEqual(of('hero', 'copy'));
    useEditorStore.setState({ primaryId: 'copy' });
    render(<SpriteAnimationInspector />);
    expect(screen.getByText('Asset: hero-sheet')).toBeTruthy();
  });
});

describe('tileset images', () => {
  it('are still there after opening another scene and coming back', () => {
    load(animatedScene('hero'));
    store().setTilesetImage('dungeon-atlas', 'data:image/png;base64,iVBORw0=');
    load({ ...animatedScene('boss'), tilesets: undefined });
    load(animatedScene('hero'));
    store().setActiveTileset('dungeon-atlas');
    render(<TilesetPanel />);
    expect(screen.getByTitle('Tile 0').style.backgroundImage).toContain('iVBORw0=');
  });
});

describe('checkpoints', () => {
  it('shows the current scene again when a restore fails after it replaced the scene', async () => {
    const engine = attachCheckpointEngine(animatedScene('hero'));
    saveProjectScenes(projectFixture('Saved'));
    const { checkpoint } = createCheckpoint(projectFixture('Other'));
    load(animatedScene('hero'));
    await vi.waitFor(() => expect(shownEntities()).toEqual(of('hero')));

    vi.useFakeTimers();
    engine.setMode('silent');
    const pending = store().restoreCheckpoint(checkpoint.id);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(shownEntities()).toEqual(of());
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(pending).resolves.toBe(false);
    expect(shownEntities()).toEqual(of('hero'));
  });
});
