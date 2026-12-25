// @vitest-environment jsdom
/** What the editor puts back when a game starts again or ends, with the real stores. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { onGameRestart } from '@/lib/gameSession/runningSession';
import { getLatestPlayTick, publishPlayTick, resetPlayTickBus } from '@/lib/playtest/playTickBus';
import { useDialogueStore } from '@/stores/dialogueStore';
import { useEditorStore } from '@/stores/editorStore';
import type { GameCameraData } from '@/stores/slices/types';
import * as toasts from '@/lib/toast';
import { createEditorSessionHost, resetEditorSession } from '../editorScriptHost';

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
    host.begin(false);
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
    host.begin(false);
    dismiss.mockClear();
    host.scripts()!.output.scriptsSlow!(['Hero']);
    host.scripts()!.output.scriptsSlow!(['Hero', 'Door']);
    expect(warning.mock.calls.map(([message]) => message)).toEqual([expect.stringContaining('The script of "Hero" is slow'), expect.stringContaining('Those of "Hero" and "Door" take the most time')]);
    const ids = warning.mock.calls.map(([, { id }]) => id);
    host.begin(false);
    expect(dismiss.mock.calls.map(([id]) => id)).toEqual(expect.arrayContaining(ids));
    dismiss.mockClear();
    host.begin(false);
    expect(dismiss.mock.calls.map(([id]) => id)).toEqual(['stopped-scripts']);
    warning.mockRestore();
    dismiss.mockRestore();
  });

  it('starts again with nothing of the last game', () => {
    play();
    expect(store().allGameCameras.cam).toMatchObject({ followDistance: 9 });
    host.begin(true);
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
