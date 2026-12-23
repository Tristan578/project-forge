// @vitest-environment jsdom
/** Sprite animation and tilesets shown after a scene load (#10559), through the real store. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { SpriteAnimationInspector } from '@/components/editor/SpriteAnimationInspector';
import { TilesetPanel } from '@/components/editor/TilesetPanel';
import { createCheckpoint, saveProjectScenes } from '@/lib/scenes/sceneManager';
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
