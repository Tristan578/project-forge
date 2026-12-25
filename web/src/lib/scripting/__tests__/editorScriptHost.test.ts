// @vitest-environment jsdom
/** What the editor puts back when a game starts again or ends, with the real stores. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { onGameRestart } from '@/lib/gameSession/runningSession';
import { getLatestPlayTick, publishPlayTick, resetPlayTickBus } from '@/lib/playtest/playTickBus';
import { useDialogueStore } from '@/stores/dialogueStore';
import { useEditorStore } from '@/stores/editorStore';
import type { GameCameraData } from '@/stores/slices/types';
import * as audioGraph from '@/lib/audio/entityAudioGraph';
import * as toasts from '@/lib/toast';
import { createInitialProject, createScene, type ProjectScenes } from '@/lib/scenes/sceneManager';
import { rememberEntitiesBeforePlay } from '@/lib/scenes/deletedEntities';
import { emptySceneFile } from '@/lib/scenes/sceneValidation';
import { createEditorSessionHost, resetEditorSession } from '../editorScriptHost';

const stored = vi.hoisted((): { list: unknown } => ({ list: null }));
vi.mock('@/lib/scenes/sceneManager', async (original) => ({
  ...await original<typeof import('@/lib/scenes/sceneManager')>(),
  loadProjectScenes: () => stored.list as ProjectScenes,
}));

const store = () => useEditorStore.getState();
const authored: GameCameraData = { mode: 'thirdPersonFollow', targetEntity: 'hero', followDistance: 5 };
const element = { id: 'a', content: 'x' } as never;
let host: ReturnType<typeof createEditorSessionHost>;

beforeEach(() => {
  resetPlayTickBus();
  useEditorStore.setState({
    allGameCameras: { cam: authored, other: authored }, activeGameCameraId: 'cam', allScripts: { hero: { source: 'function onUpdate() {}', enabled: true } },
    hudElements: [], gameWon: false, gameScore: 0,
    allGameComponents: { gem: [{ type: 'collectible', collectible: { value: 5, destroyOnCollect: true, pickupSoundAsset: null, rotateSpeed: 0 } }] },
  });
  host = createEditorSessionHost({ handle_command: vi.fn(() => ({ success: true })) } as never, vi.fn(), vi.fn());
});

describe('the editor as a place to play in', () => {
  const play = () => {
    host.begin(false, 0);
    const { output } = host.scripts()!;
    output.camera({ followDistance: 9 });
    output.score(3);
    output.hud([element]);
    host.won();
    useDialogueStore.setState({ runtime: { ...useDialogueStore.getState().runtime, isActive: true } });
    publishPlayTick({ entities: {}, inputState: { pressed: {}, axes: {} }, elapsedMs: 1 });
  };

  it('takes the messages about slow scripts away with the next Play', () => {
    const warning = vi.spyOn(toasts, 'showPersistentWarning').mockImplementation(() => {});
    const dismiss = vi.spyOn(toasts, 'dismissToast').mockImplementation(() => {});
    host.begin(false, 0);
    dismiss.mockClear();
    host.scripts()!.output.scriptsSlow!(['Hero']);
    host.scripts()!.output.scriptsSlow!(['Hero', 'Door']);
    expect(warning.mock.calls.map(([message]) => message)).toEqual([expect.stringContaining('The script of "Hero" is slow'), expect.stringContaining('Those of "Hero" and "Door" take the most time')]);
    const ids = warning.mock.calls.map(([, { id }]) => id);
    host.begin(false, 0);
    expect(dismiss.mock.calls.map(([id]) => id)).toEqual(expect.arrayContaining(ids));
    dismiss.mockClear();
    host.begin(false, 0);
    expect(dismiss.mock.calls.map(([id]) => id)).toEqual(['stopped-scripts']);
    warning.mockRestore();
    dismiss.mockRestore();
  });

  it('starts again with nothing of the last game', () => {
    play();
    expect(store().allGameCameras.cam).toMatchObject({ followDistance: 9 });
    host.begin(true, 0);
    expect(store()).toMatchObject({ allGameCameras: { cam: authored, other: authored }, hudElements: [], gameWon: false, gameScore: 0 });
    expect(useDialogueStore.getState().runtime.isActive).toBe(false);
    expect(getLatestPlayTick()).toBeNull();
  });

  it('puts the cameras back at the end, but not over those of another scene', () => {
    play();
    resetEditorSession();
    expect(store().allGameCameras.cam).toEqual(authored);
    play();
    const other: GameCameraData = { mode: 'topDown', targetEntity: null };
    useEditorStore.setState({ allGameCameras: { cam: other } });
    resetEditorSession();
    expect(store().allGameCameras).toEqual({ cam: other });
  });

  it('knows what a collectible is worth, and tells who follows the game that it starts again', () => {
    expect(['gem', 'hero', '__proto__'].map(host.valueOfCollectible)).toEqual([5, 0, 0]);
    const told = vi.fn();
    const end = onGameRestart(told);
    host.restarting!();
    end();
    host.restarting!();
    expect(told).toHaveBeenCalledOnce();
  });
});

describe('another scene of the project as a level', () => {
  const send = vi.fn(() => ({ success: true }));
  const cave = {
    ...emptySceneFile('Cave', '3d'),
    entities: [
      { entityId: 'hero', name: 'Diver', scriptData: { source: 'dive()', enabled: true }, gameCameraData: null },
      { entityId: 'pearl', name: 'Pearl', audioData: { assetId: 'ding', volume: 0.5 }, gameComponents: { components: [{ type: 'collectible', value: 20, destroyOnCollect: true, pickupSoundAsset: null, rotateSpeed: 0 }] } },
    ],
  };
  const withLevels = () => {
    let project = createInitialProject();
    const open = project.activeSceneId;
    const made = [['Cave', cave], ['Map', emptySceneFile('Map', '2d')], ['New', null]] as const;
    for (const [name, data] of made) {
      const added = createScene(project, name, '3d');
      project = { ...added.project, scenes: added.project.scenes.map((scene) => (scene.id === added.sceneId ? { ...scene, data: data as typeof scene.data } : scene)) };
    }
    stored.list = project;
    useEditorStore.setState({
      projectId: null, projectType: '3d', scenes: project.scenes.map(({ id, name, isStartScene }) => ({ id, name, isStartScene })), activeSceneId: open,
      sceneGraph: { rootIds: ['hero'], nodes: { hero: { entityId: 'hero', name: 'Hero', parentId: null, children: [], components: [], visible: true } } },
    });
    host = createEditorSessionHost({ handle_command: send } as never, vi.fn(), vi.fn());
    return project.scenes;
  };

  it('is found by its name, and one that cannot be played says why', () => {
    const [open, second] = withLevels();
    const { find } = host.levels!;
    expect(find(open.name)).toEqual({ level: null });
    expect(find('Cave')).toEqual({ level: { name: 'Cave', scene: { ...cave, sceneId: second.id } } });
    expect(find('New')).toMatchObject({ level: { scene: { entities: [], metadata: { projectType: '3d' } } } });
    expect(find('Map')).toContain('is 2D, and this game is 3D');
    expect(find('Cav')).toContain('"Cave"');
    stored.list = null;
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    expect(find('Cave')).toContain('could not be read');
  });

  it('plays with what is in its file, writes nothing to the open scene, and gives way to it whole', () => {
    const [, second] = withLevels();
    host.begin(false, 0);
    // Copied, because it is read from the store each time.
    const first = structuredClone(host.scripts()!.game.scripts());
    const { level } = host.levels!.find('Cave') as { level: NonNullable<Parameters<NonNullable<typeof host.levels>['enter']>[0]> };
    vi.useFakeTimers();
    const sounds = vi.spyOn(audioGraph, 'playSoundsOfLevel');
    const loading = vi.spyOn(toasts, 'showLoading').mockImplementation(() => {});
    host.levels!.enter(level);
    vi.advanceTimersByTime(600);
    expect(loading).toHaveBeenCalledExactlyOnceWith('Loading Cave…', expect.anything());
    const dismiss = vi.spyOn(toasts, 'dismissToast');
    host.begin(true, 7);
    expect(dismiss).toHaveBeenCalledWith(loading.mock.calls[0][1].id);
    vi.useRealTimers();
    expect([store().gameScore, store().playedLevel]).toEqual([7, 'Cave']);
    const { game, output } = host.scripts()!;
    expect(game.scripts()).toEqual([{ entityId: 'hero', source: 'dive()', enabled: true }]);
    expect(game.entities().map(({ name }) => name)).toEqual(['Diver', 'Pearl']);
    expect(game.scenes().current).toBe('Cave');
    expect([host.ui().sceneId, host.valueOfCollectible('pearl'), host.valueOfCollectible('gem')]).toEqual([second.id, 20, 0]);
    output.camera({ followDistance: 99 });
    expect(store().allGameCameras).toEqual({ cam: authored, other: authored });

    // The hierarchy still shows the level, and the person has selected something in it.
    useEditorStore.setState({
      sceneGraph: { rootIds: [], nodes: {} },
      allScripts: { ...store().allScripts, pearl: { source: 'shine()', enabled: true } },
    });
    expect(sounds).toHaveBeenLastCalledWith(expect.objectContaining({ pearl: expect.objectContaining({ assetId: 'ding', volume: 0.5 }) }), {});
    host.levels!.enter(null);
    expect(sounds).toHaveBeenLastCalledWith(null, {});
    expect(store().playedLevel).toBeNull();
    host.begin(true, 0);
    const again = host.scripts()!.game;
    expect(first.map(({ entityId }) => entityId)).toEqual(['hero']);
    expect(again.scripts()).toEqual(first);
    expect(again.entities()).toEqual([{ entityId: 'hero', name: 'Hero', type: 'unknown' }]);
  });

  it('leaves out the script of an object that was deleted in the frame of Play, also after a level', () => {
    withLevels();
    const { sceneGraph, allScripts } = store();
    const { hero } = sceneGraph.nodes;
    rememberEntitiesBeforePlay({ rootIds: ['hero', 'ghost'], nodes: { hero, ghost: { ...hero, entityId: 'ghost' } } });
    useEditorStore.setState({ allScripts: { ...allScripts, ghost: { source: 'haunt()', enabled: true } } });
    host.begin(false, 0);
    const ids = () => host.scripts()!.game.scripts().map(({ entityId }) => entityId);
    expect(ids()).toEqual(['hero']);
    host.levels!.enter({ name: 'Cave', scene: cave });
    host.begin(true, 0);
    host.levels!.enter(null);
    host.begin(true, 0);
    expect(ids()).toEqual(['hero']);
  });

  it('covers the game for half of the transition, and for at most five seconds of it', async () => {
    withLevels();
    vi.useFakeTimers();
    const covered = vi.fn();
    void host.levels!.cover('Cave', { duration: 1e9 }).then(covered);
    expect(store().sceneTransition.config).toMatchObject({ type: 'fade', duration: 5000 });
    await vi.advanceTimersByTimeAsync(2499);
    expect(covered).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(covered).toHaveBeenCalledOnce();
    void host.levels!.cover('Cave', { type: 'instant' }).then(covered);
    await vi.advanceTimersByTimeAsync(0);
    expect(covered).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});
