// @vitest-environment jsdom
/**
 * A reopened project plays without selecting anything first (#10563).
 *
 * Everything on the web side is real: the store, the dispatcher and event routing
 * `useEngineEvents` registers, and the script runner. The stand-in engine sends
 * what the bridge sends: after a load it reports the scene's name and graph and
 * nothing per entity, because every `emit_*_on_selection` system needs a selected
 * entity and `apply_scene_load` spawns with `ResyncReport::Silent`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { createElement } from 'react';
import { toast } from 'sonner';
import { SceneToolbar } from '@/components/editor/SceneToolbar';
import { useEngineEvents } from '@/hooks/useEngineEvents';
import { handlers2d } from '@/lib/chat/handlers/handlers2d';
import { sceneManagementHandlers } from '@/lib/chat/handlers/sceneManagementHandlers';
import { exportGame } from '@/lib/export/exportEngine';
import { exportAsZip } from '@/lib/export/zipExporter';
import { openSceneFilePicker } from '@/lib/sceneFile';
import { useScriptRunner } from '@/lib/scripting/useScriptRunner';
import { createCheckpoint, saveProjectScenes } from '@/lib/scenes/sceneManager';
import { attachFixtureValidator, projectFixture, sceneFixture } from '@/lib/scenes/__tests__/sceneFixture';
import { quarantineRemixedScripts } from '@/lib/security/remixSanitizer';
import { releaseEntityAudio } from '@/lib/audio/entityAudioGraph';
import { useChatStore } from '@/stores/chatStore';
import { useEditorStore } from '@/stores/editorStore';
import { cancelDeferredSceneLoad, setSceneDispatcher } from '@/stores/slices/sceneSlice';

vi.mock('@/lib/scripting/scriptWorkerLoader', () => ({
  newScriptWorker: () => new Worker(new URL('http://localhost/worker.js')),
  // Loaded. `scriptWorkerLoader.test.ts` and `scriptRunner.test.ts` cover the wait.
  loadScriptWorker: () => null,
}));

vi.mock('@/lib/sceneFile', async (original) => ({
  ...(await original<typeof import('@/lib/sceneFile')>()), openSceneFilePicker: vi.fn(),
}));
vi.mock('@/lib/export/zipExporter', () => ({ exportAsZip: vi.fn(async () => new Blob(['game'])) }));
vi.mock('@/lib/audio/entityAudioGraph', async (original) => ({
  ...(await original<typeof import('@/lib/audio/entityAudioGraph')>()), releaseEntityAudio: vi.fn(),
}));

type Message = { type: string } & Record<string, unknown>;
let workerMessages: Message[] = [];
vi.stubGlobal('Worker', class {
  onmessage = null;
  postMessage(message: Message) { workerMessages.push(message); }
  terminate() {}
});

function entity(entityId: string, data: Record<string, unknown> = {}) {
  return {
    entityId, entityType: 'cube', name: entityId, parentId: null, visible: true,
    transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
    physicsEnabled: false, ...data,
  };
}
const script = (source: string, enabled = true) => ({ scriptData: { source, enabled } });
const scene = (name: string, entities: unknown[]) =>
  JSON.stringify({ ...sceneFixture(name), entities });

const PLAYER = { type: 'characterController', speed: 7, jumpHeight: 8, gravityScale: 1, canDoubleJump: false };
const COIN = { type: 'collectible', value: 1, destroyOnCollect: true, pickupSoundAsset: null, rotateSpeed: 90 };
const WIN = { type: 'winCondition', conditionType: 'collectAll', targetScore: null, targetEntityId: null };
const has = (...components: unknown[]) => ({ gameComponents: { components } });

/** A small winnable game, spelled the way the engine writes a scene file. */
const GAME = scene('Game', [
  entity('player', { ...script('onUpdate = 1'), ...has(PLAYER) }),
  entity('coin', { ...script('onStart = 1'), ...has(COIN) }),
  entity('goal', has(WIN)),
  entity('camera', {
    gameCameraData: {
      mode: { FirstPerson: { eye_height: 1.5, mouse_sensitivity: 0.2, fov: 80, pitch_clamp: [-80, 80] } },
      target_entity: 'player',
    },
    activeGameCamera: true,
  }),
  entity('hero2d', {
    physics2dData: {
      body_type: 'Dynamic', collider_shape: 'Box', size: [1, 4], radius: 0.5, vertices: [], mass: 1,
      friction: 0.5, restitution: 0, gravity_scale: 1, is_sensor: false, lock_rotation: true,
      continuous_detection: false, one_way_platform: false, surface_velocity: [0, 0],
    },
    physics2dEnabled: true,
  }),
  entity('map', {
    tilemapData: {
      tilesetAssetId: 'tiles', tileSize: [16, 16], mapSize: [2, 1], origin: 'TopLeft',
      layers: [{
        name: 'Ground', tiles: [3, null], visible: true, opacity: 1, isCollision: true, collisionShapes: ['slopeLeft', 'none'],
      }],
    },
    tilemapEnabled: true,
  }),
  entity('rig', {
    skeleton2dData: {
      bones: [{
        name: 'root', parentBone: null, localPosition: [1, 2, 0], localRotation: 0, localScale: [1, 1],
        length: 5, color: [1, 1, 1, 1],
      }],
      slots: [], skins: { default: { name: 'default', attachments: {} } }, activeSkin: 'default', ikConstraints: [],
    },
    skeleton2dEnabled: true,
  }),
]);

function attachEngine() {
  let emit: (event: unknown) => void = () => {};
  let current = JSON.parse(scene('Empty', [])) as { metadata: { name: string }; entities: ReturnType<typeof entity>[] };
  const sent: string[] = [];
  const payloads: Record<string, unknown>[] = [];
  const frame: (() => void)[] = [];
  const replies: Record<string, unknown> = {};
  /** The scripts as the engine has them. Stop puts back those from before Play, and says nothing about it. */
  let scripts: Record<string, boolean> = {};
  let beforePlay = scripts;
  let corrupt = false;
  const report = (type: string, payload: unknown) => emit({ type, payload });
  const reportGraph = () => report('SCENE_GRAPH_UPDATE', {
    nodes: Object.fromEntries(current.entities.map(({ entityId, name, parentId, visible }) =>
      [entityId, { entityId, name, parentId, visible, children: [], components: [] }])),
    rootIds: current.entities.map(({ entityId }) => entityId),
  });
  const adopt = (next: typeof current) => {
    current = next;
    scripts = Object.fromEntries(next.entities.flatMap((e) => {
      const { scriptData } = e as unknown as { scriptData?: { enabled: boolean } };
      return scriptData ? [[e.entityId, scriptData.enabled]] : [];
    }));
    report('SELECTION_CHANGED', { selectedIds: [], primaryId: null, primaryName: null });
    report('SCENE_LOADED', { name: next.metadata.name });
    reportGraph();
  };
  /** The entity goes away. The bridge says so only by leaving it out of the next graph. */
  const remove = (id: string) => frame.push(() => {
    current = { ...current, entities: current.entities.filter(({ entityId }) => entityId !== id) };
    reportGraph();
  });
  /** Undo of a delete, or Stop: `spawn_from_snapshot` re-reports what `resyncs_for_snapshot` lists. */
  const bringBack = (from: string, id: string) => frame.push(() => {
    const back = (JSON.parse(from) as typeof current).entities.find(({ entityId }) => entityId === id)!;
    const { scriptData, gameComponents, gameCameraData, activeGameCamera } = back as unknown as {
      scriptData?: unknown; gameComponents?: { components: unknown[] }; gameCameraData?: unknown; activeGameCamera?: boolean;
    };
    if (scriptData) report('SCRIPT_CHANGED', { entityId: id, script: scriptData });
    if (gameComponents) report('GAME_COMPONENT_CHANGED', { entityId: id, components: gameComponents.components });
    // The flat form of the camera in GAME, as `GameCameraMode::to_flat` writes it.
    if (gameCameraData) {
      report('GAME_CAMERA_CHANGED', {
        entityId: id, targetEntity: 'player', mode: 'firstPerson', eyeHeight: 1.5, mouseSensitivity: 0.2, fov: 80, pitchClamp: [-80, 80],
      });
    }
    if (activeGameCamera) report('ACTIVE_GAME_CAMERA_CHANGED', { entityId: id });
    current = { ...current, entities: [...current.entities, back] };
    reportGraph();
  });
  const wasm = {
    set_event_callback: (callback: (event: unknown) => void) => { emit = callback; },
    handle_command: (command: string, payload: unknown) => {
      sent.push(command);
      payloads.push({ command, ...(payload as object) });
      if (replies[command]) return replies[command];
      const body = payload as Record<string, string>;
      if (command === 'load_scene') {
        const next = JSON.parse(body.json);
        const wrong = corrupt && next.metadata.name === 'Game';
        frame.push(() => adopt(wrong ? JSON.parse(scene('Wrong', [])) : next));
      }
      if (command === 'new_scene') frame.push(() => adopt(JSON.parse(scene('Untitled', []))));
      if (command === 'set_script') frame.push(() => { scripts = { ...scripts, [body.entityId]: (payload as { enabled: boolean }).enabled }; });
      if (command === 'play') frame.push(() => { beforePlay = scripts; report('ENGINE_MODE_CHANGED', { mode: 'play' }); });
      if (command === 'stop') {
        frame.push(() => {
          scripts = beforePlay;
          const count = sent.length;
          report('ENGINE_MODE_CHANGED', { mode: 'edit' });
          // It cannot take a command while it reports.
          expect(sent).toHaveLength(count);
        });
      }
      if (command === 'export_scene') {
        frame.push(() => report('SCENE_EXPORTED', {
          json: JSON.stringify(current), name: current.metadata.name, requestId: body.requestId,
        }));
      }
      return { success: true };
    },
  };
  renderHook(() => {
    useEngineEvents({ wasmModule: wasm as never });
    useScriptRunner({ wasmModule: wasm });
  });
  /** Let the engine run its next frame. */
  const tick = async () => { await act(async () => { for (const step of frame.splice(0)) step(); }); };
  /** The engine names a selection but does not repeat its game components. */
  const select = (id: string) => frame.push(() => {
    const selected = current.entities.find(({ entityId }) => entityId === id);
    if (!selected) throw new Error('Cannot select an object not in this scene');
    report('SELECTION_CHANGED', { selectedIds: [id], primaryId: id, primaryName: selected.name });
  });
  /** Accept the checkpoint, then end up holding something else. */
  const corruptNextRestore = () => { corrupt = true; };
  return { sent, payloads, replies, tick, select, engineScripts: () => scripts, corruptNextRestore, remove, bringBack };
}

const state = () => useEditorStore.getState();
const holds = () => ({
  scripts: Object.keys(state().allScripts), components: Object.keys(state().allGameComponents),
  cameras: Object.keys(state().allGameCameras), activeCamera: state().activeGameCameraId,
  physics2d: Object.keys(state().physics2d), enabled2d: state().physics2dEnabled,
  tilemaps: Object.keys(state().tilemaps), skeletons: Object.keys(state().skeletons2d),
});
const NOTHING = {
  scripts: [], components: [], cameras: [], activeCamera: null, physics2d: [], enabled2d: {}, tilemaps: [], skeletons: [],
};
const init = () => workerMessages.find((message) => message.type === 'init');

const untouched = useEditorStore.getInitialState();
beforeEach(() => {
  localStorage.clear();
  workerMessages = [];
  useEditorStore.setState(untouched, true);
  useChatStore.setState({ messages: [] });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  cancelDeferredSceneLoad();
  setSceneDispatcher(null);
  vi.restoreAllMocks();
});

describe('reopening a project and pressing Play', () => {
  it.each(['before the engine starts', 'with the engine running'])('runs every script, opened %s', async (when) => {
    if (when === 'before the engine starts') state().loadScene(GAME, { deferUntilEngineAttaches: true });
    const engine = attachEngine();
    if (when === 'with the engine running') state().loadScene(GAME, { deferUntilEngineAttaches: true });
    await engine.tick();

    expect(state().play()).toBe(true);
    await engine.tick();

    expect(init()?.scripts).toEqual([
      { entityId: 'player', source: 'onUpdate = 1', enabled: true },
      { entityId: 'coin', source: 'onStart = 1', enabled: true },
    ]);
    // The engine already has all of this: only the load and Play went to it. `get_mode` asks if it takes commands.
    expect(engine.sent.filter((command) => !['get_mode', 'load_scene', 'play'].includes(command))).toEqual([]);
  });

  it('shows the win check the saved components, with their values', async () => {
    const engine = attachEngine();
    state().loadScene(scene('No goal', [entity('player', has(PLAYER))]));
    await engine.tick();
    expect(state().play()).toBe(false);

    state().loadScene(GAME);
    await engine.tick();
    expect(state().play()).toBe(true);
    expect(state().allGameComponents.player).toEqual([{
      type: 'characterController',
      characterController: { speed: 7, jumpHeight: 8, gravityScale: 1, canDoubleJump: false },
    }]);
  });

  it('gives scripts the camera, 2D body, tilemap and skeleton they ask about', async () => {
    const engine = attachEngine();
    state().loadScene(GAME);
    await engine.tick();
    state().play();
    await engine.tick();

    expect(state().activeGameCameraId).toBe('camera');
    expect(state().allGameCameras.camera).toMatchObject({
      mode: 'firstPerson', targetEntity: 'player', firstPersonHeight: 1.5, firstPersonMouseSensitivity: 0.2,
      engineParams: { fov: 80, pitchClamp: [-80, 80] },
    });
    expect(state().physics2d.hero2d).toMatchObject({ bodyType: 'dynamic', colliderShape: 'box', size: [1, 4] });
    expect(state().physics2dEnabled).toEqual({ hero2d: true });
    expect(init()?.tilemapStates).toEqual({
      map: { tileSize: [16, 16], mapSize: [2, 1], layers: [{ tiles: [3, null] }], origin: 'TopLeft' },
    });
    expect(init()?.skeletonStates).toMatchObject({ rig: { activeSkin: 'default', bones: [{ name: 'root', length: 5 }] } });
  });

  it('keeps the scripts of a remix turned off', async () => {
    const engine = attachEngine();
    const { sceneData } = quarantineRemixedScripts(JSON.parse(GAME));
    state().loadScene(JSON.stringify(sceneData));
    await engine.tick();
    state().play();
    await engine.tick();
    expect((init()?.scripts as { enabled: boolean }[]).map(({ enabled }) => enabled)).toEqual([false, false]);
  });
});

describe('the store follows the scene', () => {
  const OTHER = scene('Other', [entity('npc', script('npc()'))]);

  it('uses reloaded game components when the same object is selected and one field is edited (#10665)', async () => {
    const engine = attachEngine();
    expect(state().loadScene(GAME)).toBe(true);
    await engine.tick();
    engine.select('player');
    await engine.tick();
    expect(state().primaryGameComponents).toEqual([{
      type: 'characterController',
      characterController: { speed: 7, jumpHeight: 8, gravityScale: 1, canDoubleJump: false },
    }]);

    // An earlier file has the same entity ID but different authored fields.
    expect(state().loadScene(scene('Earlier', [entity('player', has({
      ...PLAYER, speed: 3, jumpHeight: 4,
    }))]))).toBe(true);
    await engine.tick();
    engine.select('player');
    await engine.tick();
    const [component] = state().primaryGameComponents ?? [];
    expect(component).toEqual({
      type: 'characterController',
      characterController: { speed: 3, jumpHeight: 4, gravityScale: 1, canDoubleJump: false },
    });
    if (component?.type !== 'characterController') throw new Error('Reloaded controller not found');

    // The Inspector sends the entire component even when only speed changes.
    state().updateGameComponent('player', {
      ...component, characterController: { ...component.characterController, speed: 5 },
    });
    expect(engine.payloads.at(-1)).toMatchObject({
      command: 'update_game_component', entityId: 'player', componentType: 'character_controller',
      properties: { speed: 5, jumpHeight: 4, gravityScale: 1, canDoubleJump: false },
    });
  });

  it('does not describe a removed game component on an object with the same id after reload (#10665)', async () => {
    const engine = attachEngine();
    expect(state().loadScene(GAME)).toBe(true);
    await engine.tick();
    engine.select('player');
    await engine.tick();
    expect(state().primaryGameComponents).toHaveLength(1);

    expect(state().loadScene(scene('Earlier', [entity('player')]))).toBe(true);
    await engine.tick();
    engine.select('player');
    await engine.tick();
    expect(state().primaryGameComponents).toBeNull();
    expect(Object.hasOwn(state().allGameComponents, 'player')).toBe(false);
    expect(engine.sent).not.toContain('update_game_component');
  });

  it('drops everything of the last scene when another one is loaded', async () => {
    const engine = attachEngine();
    state().loadScene(GAME);
    await engine.tick();
    useEditorStore.setState({
      primaryScript: { source: 'old', enabled: true }, primaryGameComponents: [], skeletalAnimations2d: { rig: [] },
    });
    state().loadScene(OTHER);
    await engine.tick();
    expect(holds()).toEqual({ ...NOTHING, scripts: ['npc'] });
    expect(state()).toMatchObject({ primaryScript: null, primaryGameComponents: null });
    expect(state().skeletalAnimations2d).toEqual({});
  });

  it('is empty after a new scene, and keeps what is added to it before the engine applies it', async () => {
    const engine = attachEngine();
    state().loadScene(GAME);
    await engine.tick();
    state().newScene();
    expect(holds()).toEqual(NOTHING);
    state().setScript('fresh', 'fresh()', true);
    await engine.tick();
    expect(holds()).toEqual({ ...NOTHING, scripts: ['fresh'] });
  });

  it('holds only the template after one is loaded', async () => {
    const engine = attachEngine();
    state().loadScene(GAME);
    await engine.tick();
    const loading = state().loadTemplate('platformer');
    await vi.waitFor(() => expect(engine.sent.filter((command) => command === 'load_scene')).toHaveLength(2));
    await engine.tick();
    expect(await loading).toMatchObject({ success: true });
    expect(holds()).toMatchObject({ cameras: [], activeCamera: null, skeletons: [] });
    expect(Object.keys(state().allScripts)).not.toEqual([]);
    for (const id of [...holds().scripts, ...holds().components]) expect(state().sceneGraph.nodes).toHaveProperty(id);
  });

  it('has none of the goals and components of the template before (#10795)', async () => {
    const engine = attachEngine();
    let loads = 0;
    const open = async (id: string) => {
      const loading = state().loadTemplate(id);
      loads += 1;
      await vi.waitFor(() => expect(engine.sent.filter((command) => command === 'load_scene')).toHaveLength(loads));
      await engine.tick();
      expect(await loading).toMatchObject({ success: true });
      return state().allGameComponents;
    };
    const alone = await open('runner');
    expect(Object.values(await open('platformer')).flat().map(({ type }) => type)).toContain('winCondition');
    // Both have an object with this id, so it does not go with the last scene's objects.
    expect(alone).toHaveProperty('player');
    state().addGameComponent('player', { type: 'winCondition', winCondition: { conditionType: 'score', targetScore: 5, targetEntityId: null } });
    expect(await open('runner')).toEqual(alone);
  });

  it.each(['load_scene', 'new_scene'])('is unchanged when the engine refuses %s', async (command) => {
    const engine = attachEngine();
    state().loadScene(GAME);
    await engine.tick();
    const before = holds();
    engine.replies[command] = { success: false, error: 'Refused' };
    expect(command === 'load_scene' ? state().loadScene(OTHER) : state().newScene()).toBe(false);
    expect(holds()).toEqual(before);
    expect(before.scripts).toEqual(['player', 'coin']);
  });

  /** Restore a checkpoint of GAME while OTHER is open. */
  async function restoreGame(engine: ReturnType<typeof attachEngine>) {
    attachFixtureValidator();
    const project = projectFixture('Saved');
    project.scenes[0].data = JSON.parse(GAME);
    saveProjectScenes(project, null);
    const { checkpoint } = createCheckpoint(project, 'Before', null);
    state().setScenes([{ id: 'scene_1', name: 'Saved', isStartScene: true }], 'scene_1');
    state().loadScene(OTHER);
    await engine.tick();

    let done = false;
    const restoring = state().restoreCheckpoint(checkpoint.id).finally(() => { done = true; });
    for (let i = 0; i < 20 && !done; i += 1) await engine.tick();
    return restoring;
  }

  it('follows a restored checkpoint', async () => {
    expect(await restoreGame(attachEngine())).toBe(true);
    expect(holds().scripts).toEqual(['player', 'coin']);
  });

  it('goes back to the open scene when a checkpoint fails after the engine took it', async () => {
    const engine = attachEngine();
    engine.corruptNextRestore();
    expect(await restoreGame(engine)).toBe(false);
    expect(engine.sent.filter((command) => command === 'load_scene')).toHaveLength(3);
    expect(holds()).toEqual({ ...NOTHING, scripts: ['npc'] });
  });
});

/** Which scripts the worker was started with, and whether each is on. */
const started = () => Object.fromEntries((init()?.scripts as { entityId: string; enabled: boolean }[])
  .map(({ entityId, enabled }) => [entityId, enabled]));

describe('a scene file from outside', () => {
  const FILE = scene('File', [
    entity('goal', { ...has({ ...WIN, conditionType: 'score', targetScore: 5 }) }),
    entity('a', { scriptData: { source: 'a()', enabled: true, template: 'jump' } }),
    entity('b', script('b()')),
    entity('off', script('off()', false)),
  ]);

  async function pick(engine: ReturnType<typeof attachEngine>, json: string) {
    vi.mocked(openSceneFilePicker).mockResolvedValue(json);
    const notice = vi.spyOn(toast, 'warning').mockReturnValue('');
    render(createElement(SceneToolbar));
    await act(async () => { screen.getByRole('button', { name: /load scene/i }).click(); });
    await engine.tick();
    return notice;
  }
  type Notice = { action: { label: string; onClick: () => void } };

  it('opens with its scripts off, in the engine and in the editor, and says so', async () => {
    const engine = attachEngine();
    const notice = await pick(engine, FILE);
    const sent = JSON.parse(engine.payloads.find(({ command }) => command === 'load_scene')!.json as string);
    expect(sent.entities.map((e: { scriptData?: { enabled: boolean } }) => e.scriptData?.enabled)).toEqual([undefined, false, false, false]);
    expect(notice).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^2 scripts in this file \(on "a" and "b"\) were turned off\..* in the Scripts panel\.$/),
      expect.objectContaining({ duration: Infinity, closeButton: true }),
    );
    expect(state().play()).toBe(true);
    await engine.tick();
    expect(started()).toEqual({ a: false, b: false, off: false });
  });

  it('turns exactly those back on when the person says so', async () => {
    const engine = attachEngine();
    const notice = await pick(engine, FILE);
    const { action } = notice.mock.calls[0][1] as unknown as Notice;
    expect(action.label).toBe('Turn on 2 scripts');
    action.onClick();
    expect(engine.payloads.filter(({ command }) => command === 'set_script')).toEqual([
      { command: 'set_script', entityId: 'a', source: 'a()', enabled: true, template: 'jump' },
      { command: 'set_script', entityId: 'b', source: 'b()', enabled: true, template: undefined },
    ]);
    state().play();
    await engine.tick();
    expect(started()).toEqual({ a: true, b: true, off: false });
  });

  it.each(['play', 'paused'] as const)('turns them on after Stop when the person says so in %s', async (mode) => {
    const engine = attachEngine();
    const notice = await pick(engine, FILE);
    state().play();
    await engine.tick();
    act(() => { useEditorStore.setState({ engineMode: mode }); });
    (notice.mock.calls[0][1] as unknown as Notice).action.onClick();
    expect(engine.sent).not.toContain('set_script');
    expect(state().allScripts).toMatchObject({ a: { enabled: false }, b: { enabled: false } });
    expect(toast.getHistory().at(-1)).toMatchObject({ title: 'The scripts turn on when the game stops.' });

    state().stop();
    await engine.tick();
    await engine.tick();
    // The engine and the editor agree, so a save keeps the choice.
    expect(engine.engineScripts()).toEqual({ a: true, b: true, off: false });
    expect(state().allScripts).toMatchObject({ a: { enabled: true }, b: { enabled: true }, off: { enabled: false } });
  });

  it('forgets the choice when another scene opens before the game stops', async () => {
    const engine = attachEngine();
    const notice = await pick(engine, FILE);
    state().play();
    await engine.tick();
    (notice.mock.calls[0][1] as unknown as Notice).action.onClick();
    state().loadScene(FILE.replaceAll('"enabled":true', '"enabled":false'));
    await engine.tick();
    state().stop();
    await engine.tick();
    expect(engine.sent).not.toContain('set_script');
  });

  it('keeps the offer when a template cannot be opened', async () => {
    const engine = attachEngine();
    const notice = await pick(engine, FILE);
    const dismiss = vi.spyOn(toast, 'dismiss');
    expect(await state().loadTemplate('no-such-template')).toMatchObject({ success: false });
    expect(dismiss).not.toHaveBeenCalled();
    (notice.mock.calls[0][1] as unknown as Notice).action.onClick();
    expect(engine.sent.filter((command) => command === 'set_script')).toHaveLength(2);
  });

  it('takes the offer away when another scene opens, even one with the same objects', async () => {
    const engine = attachEngine();
    const notice = await pick(engine, FILE);
    const dismiss = vi.spyOn(toast, 'dismiss');
    state().loadScene(FILE.replaceAll('"enabled":true', '"enabled":false'));
    await engine.tick();
    expect(dismiss).toHaveBeenCalledWith((notice.mock.calls[0][1] as { id: string }).id);
    (notice.mock.calls[0][1] as unknown as Notice).action.onClick();
    expect(engine.sent).not.toContain('set_script');
  });

  it('leaves a script alone that was changed since the file was opened', async () => {
    const engine = attachEngine();
    const notice = await pick(engine, FILE);
    state().setScript('a', 'changed()', false);
    (notice.mock.calls[0][1] as unknown as Notice).action.onClick();
    expect(state().allScripts).toMatchObject({ a: { source: 'changed()', enabled: false }, b: { enabled: true } });
  });

  it('passes a file with no script turned on through as it is, and says nothing', async () => {
    const engine = attachEngine();
    const quiet = FILE.replaceAll('"enabled":true', '"enabled":false');
    expect(await pick(engine, quiet)).not.toHaveBeenCalled();
    expect(engine.payloads.find(({ command }) => command === 'load_scene')!.json).toBe(quiet);
  });

  it('says nothing about scripts when the engine refuses the file', async () => {
    const engine = attachEngine();
    engine.replies.load_scene = { success: false, error: 'Refused' };
    expect(await pick(engine, FILE)).not.toHaveBeenCalled();
  });

  it('opens nothing when the scripts cannot be turned off', async () => {
    const engine = attachEngine();
    const depth = 200_000;
    const hostile = FILE.replace(/}$/, `,"x":${'['.repeat(depth)}${']'.repeat(depth)}}`);
    await pick(engine, hostile);
    expect(engine.sent).not.toContain('load_scene');
  });

  // Serde reads a struct from a list of its fields too, so these are forms the engine accepts.
  it.each(['picked', 'loaded by the assistant'])('leaves no script on that is written as a list, %s', async (how) => {
    const engine = attachEngine();
    const listed = scene('File', [
      Object.values(entity('whole', { scriptData: ['whole()', true] })),
      ...JSON.parse(FILE).entities,
      entity('list', { scriptData: ['list()', true, null] }),
      entity('listOff', { scriptData: ['listOff()', false] }),
    ]);
    const notice = vi.spyOn(toast, 'warning').mockReturnValue('');
    if (how === 'picked') await pick(engine, listed);
    else await sceneManagementHandlers.load_scene({ json: listed }, { store: state() } as never);
    await engine.tick();
    const sent = JSON.parse(engine.payloads.find(({ command }) => command === 'load_scene')!.json as string);
    expect(sent.entities.some(Array.isArray)).toBe(false);
    state().play();
    await engine.tick();
    expect(started()).toEqual({ a: false, b: false, off: false, list: false, listOff: false });
    if (how !== 'picked') return;
    state().stop();
    await engine.tick();
    // Exactly the scripts that were on, although the objects before them were left out.
    (notice.mock.calls[0][1] as unknown as Notice).action.onClick();
    expect(engine.payloads.filter(({ command }) => command === 'set_script').map(({ entityId }) => entityId)).toEqual(['a', 'b', 'list']);
  });

  it('refuses a scene that is a list as a whole', async () => {
    const engine = attachEngine();
    const result = await sceneManagementHandlers.load_scene({ json: JSON.stringify(Object.values(JSON.parse(FILE))) }, { store: state() } as never);
    expect(result).toMatchObject({ success: false, error: expect.stringMatching(/^The scene was not loaded\..*The current scene is unchanged\.$/) });
    expect(engine.sent).not.toContain('load_scene');
  });

  it('is treated the same when the assistant or a connected agent loads it, and tells the person without the offer', async () => {
    const engine = attachEngine();
    const notice = vi.spyOn(toast, 'warning').mockReturnValue('');
    const result = await sceneManagementHandlers.load_scene({ json: FILE }, { store: state() } as never);
    expect(result).toMatchObject({ success: true, result: { scriptsTurnedOff: 2 } });
    expect(notice).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^2 scripts in this scene .*Scripts panel\.$/), expect.anything());
    expect(notice.mock.calls[0][1]).not.toHaveProperty('action');
    await engine.tick();
    state().play();
    await engine.tick();
    expect(started()).toEqual({ a: false, b: false, off: false });
  });
});

it('keeps the collision shapes of a tilemap when the assistant changes one tile', async () => {
  const engine = attachEngine();
  state().loadScene(GAME);
  await engine.tick();
  const args = { entityId: 'map', layerIndex: 0, x: 1, y: 0, tileIndex: 9 };
  expect(await handlers2d.set_tile(args, { store: state() } as never)).toMatchObject({ success: true });
  expect(engine.payloads.at(-1)).toMatchObject({
    command: 'set_tilemap_data', layers: [{ tiles: [3, 9], collisionShapes: ['slopeLeft', 'none'] }],
  });
});

it('exports the scripts of a reopened project', async () => {
  const engine = attachEngine();
  state().loadScene(GAME);
  await engine.tick();
  const exporting = exportGame({ title: 'Game', mode: 'zip', resolution: 'responsive', bgColor: '#000000', includeDebug: false });
  await vi.waitFor(() => expect(engine.sent).toContain('export_scene'));
  await engine.tick();
  await exporting;
  expect(vi.mocked(exportAsZip).mock.calls[0][1]).toMatchObject({
    player: { source: 'onUpdate = 1', enabled: true }, coin: { source: 'onStart = 1', enabled: true },
  });
});

const SAVED = scene('Saved', [
  entity('hero', {
    spriteData: {
      texture_asset_id: 'hero.png', color_tint: [1, 0.5, 0, 1], flip_x: true, flip_y: false, custom_size: [32, 48],
      sorting_layer: 'Foreground', sorting_order: 7, anchor: 'BottomCenter',
    },
    joint2dData: {
      target_entity_id: 'cart', joint_type: { Spring: { rest_length: 2.5, stiffness: 60, damping: 0.75 } },
      local_anchor1: [0.5, -0.5], local_anchor2: [0, 1],
    },
  }),
  entity('cave', {
    reverbZoneData: {
      shape: { type: 'sphere', radius: 9 }, preset: 'cave', wetMix: 0.8, decayTime: 3, preDelay: 20, blendRadius: 2, priority: 4,
    },
    reverbZoneEnabled: true,
  }),
  entity('hills', {
    terrainData: {
      noiseType: 'simplex', octaves: 3, frequency: 0.05, amplitude: 0.4, heightScale: 12, seed: 9, resolution: 128, size: 80,
    },
  }),
]);

describe('deleting an object (#10574)', () => {
  async function openGame() {
    const engine = attachEngine();
    state().loadScene(GAME);
    await engine.tick();
    return engine;
  }

  it('drops its script and its win condition, and undo brings both back', async () => {
    const engine = await openGame();
    engine.remove('coin');
    engine.remove('goal');
    await engine.tick();
    expect(holds()).toMatchObject({ scripts: ['player'], components: ['player'] });
    expect(state().play()).toBe(false);

    engine.bringBack(GAME, 'coin');
    engine.bringBack(GAME, 'goal');
    await engine.tick();
    expect(state().play()).toBe(true);
    await engine.tick();
    expect((init()?.scripts as { entityId: string }[]).map(({ entityId }) => entityId)).toEqual(['player', 'coin']);
  });

  it('drops everything else it had, and silences it', async () => {
    const engine = await openGame();
    state().setEntityAudio('map', { assetId: 'a' } as never);
    for (const id of ['camera', 'hero2d', 'map', 'rig']) engine.remove(id);
    await engine.tick();
    expect(holds()).toEqual({ ...NOTHING, scripts: ['player', 'coin'], components: ['player', 'coin', 'goal'] });
    expect(state().entityAudio).toEqual({});
    expect(releaseEntityAudio).toHaveBeenCalledWith('map');
  });

  it('takes a camera that comes back from the engine', async () => {
    const engine = await openGame();
    const camera = state().allGameCameras.camera;
    engine.remove('camera');
    await engine.tick();
    engine.bringBack(GAME, 'camera');
    await engine.tick();
    expect(state()).toMatchObject({ allGameCameras: { camera }, activeGameCameraId: 'camera' });
  });

  it('does not give a deleted camera to the same object in the next scene', async () => {
    const engine = await openGame();
    engine.remove('camera');
    await engine.tick();
    state().loadScene(scene('Other', [entity('camera')]));
    await engine.tick();
    expect(holds()).toEqual(NOTHING);
  });

  it('keeps data for an object the engine has not listed yet', async () => {
    const engine = await openGame();
    state().setScript('spawning', 'new()', true);
    engine.remove('rig');
    await engine.tick();
    expect(holds().scripts).toContain('spawning');
  });

  it.each([['Stop reports the scene again', true], ['the next change after Stop does', false]])(
    'forgets an object deleted in the frame that starts Play, once %s, and never runs its script',
    async (_when, atStop) => {
      const engine = await openGame();
      // The bridge reports the mode in `Update` and the graph after it, in `PostUpdate`.
      state().play();
      engine.remove('coin');
      await engine.tick();
      expect(Object.keys(started())).toEqual(['player']);
      engine.remove('rig');
      await engine.tick();

      state().stop();
      if (atStop) engine.bringBack(GAME, 'rig');
      await engine.tick();
      if (!atStop) {
        engine.bringBack(GAME, 'rig');
        await engine.tick();
      }
      expect(holds()).toMatchObject({ scripts: ['player'], components: ['player', 'goal'], skeletons: ['rig'] });
    },
  );

  it('does not let a late graph of the last scene remove data of the next one', async () => {
    const engine = await openGame();
    engine.remove('coin');
    state().loadScene(scene('Next', [entity('coin', script('next()'))]));
    expect(holds().scripts).toEqual(['coin']);
    await engine.tick();
    expect(holds().scripts).toEqual(['coin']);
    // And deletions count again from there.
    engine.remove('coin');
    await engine.tick();
    expect(holds()).toEqual(NOTHING);
  });

  it('forgets the sprite, joint, reverb zone, terrain and field markers of a deleted object', async () => {
    const engine = attachEngine();
    state().loadScene(SAVED);
    await engine.tick();
    useEditorStore.setState({ gameComponentAdjustments: { hero: {}, cave: {} } });
    for (const id of ['hero', 'cave', 'hills']) engine.remove(id);
    await engine.tick();
    const { sprites, joints2d, reverbZones, reverbZonesEnabled, terrainData, gameComponentAdjustments } = state();
    expect([sprites, joints2d, reverbZones, reverbZonesEnabled, terrainData, gameComponentAdjustments])
      .toEqual([{}, {}, {}, {}, {}, {}]);
  });

  it('leaves an object that a running game removes alone, because Stop restores it', async () => {
    const engine = await openGame();
    const before = holds();
    state().play();
    await engine.tick();
    for (const id of ['coin', 'camera']) engine.remove(id);
    await engine.tick();
    expect(holds()).toEqual(before);
    state().stop();
    for (const id of ['coin', 'camera']) engine.bringBack(GAME, id);
    await engine.tick();
    expect(holds()).toEqual(before);
  });
});

describe('edits during Play (#10584)', () => {
  async function playGame() {
    const engine = attachEngine();
    state().loadScene(GAME);
    await engine.tick();
    state().play();
    await engine.tick();
    return engine;
  }
  const stopGame = async (engine: ReturnType<typeof attachEngine>) => {
    state().stop();
    await engine.tick();
    engine.sent.length = 0;
    engine.payloads.length = 0;
    return engine;
  };

  it('keeps a changed, a new and a switched off script, here and in the engine', async () => {
    const engine = await playGame();
    state().setScript('player', 'onUpdate = 2', true);
    state().setScript('goal', 'onStart = 3', true, 'goal-script');
    state().setScript('coin', 'onStart = 1', false);
    await engine.tick();
    state().stop();
    await engine.tick();
    await engine.tick();
    expect(state().allScripts).toMatchObject({
      player: { source: 'onUpdate = 2', enabled: true },
      goal: { source: 'onStart = 3', enabled: true, template: 'goal-script' },
      coin: { source: 'onStart = 1', enabled: false },
    });
    expect(engine.payloads.filter(({ command }) => command === 'set_script').slice(3)).toMatchObject([
      { entityId: 'player', source: 'onUpdate = 2' }, { entityId: 'coin', enabled: false }, { entityId: 'goal', source: 'onStart = 3' },
    ]);
    expect(engine.engineScripts()).toEqual({ player: true, coin: false, goal: true });
  });

  it('shows everything else as it was before Play, as the engine has it', async () => {
    const before = await playGame().then(async (engine) => {
      const { allGameComponents, tilemaps, physics2d, entityAudio, activeGameCameraId } = state();
      state().setScript('of the game', 'gone()', true);
      state().removeScript('player');
      act(() => useEditorStore.setState({
        allGameComponents: { player: [] }, tilemaps: { ...tilemaps, map: { ...tilemaps.map, mapSize: [9, 9] } }, physics2d: {},
        entityAudio: { map: { assetId: null } as never }, activeGameCameraId: null,
      }));
      await stopGame(engine);
      expect(engine.sent).toEqual([]);
      return { allGameComponents, tilemaps, physics2d, entityAudio, activeGameCameraId };
    });
    expect(state()).toMatchObject(before);
    expect(state().allGameComponents.coin).toHaveLength(1);
    expect(Object.keys(state().allScripts)).toEqual(['player', 'coin']);
    expect(state().entityAudio).toEqual({});
  });

  it('asks the engine again what the selected object has', async () => {
    const engine = await playGame();
    state().selectEntity('coin', 'replace');
    state().selectEntity('player', 'add');
    state().setPrimaryPhysics({ mass: 5 } as never, true);
    state().addGameComponent('player', { type: 'health', health: { maxHp: 1 } } as never);
    engine.sent.length = 0;
    state().stop();
    await engine.tick();
    expect(engine.sent).toEqual(['stop', 'select_entity']);
    expect(engine.payloads.at(-1)).toMatchObject({ entityId: 'player', mode: 'add' });
    expect(state()).toMatchObject({ primaryId: 'player', selectedIds: new Set(['coin', 'player']), primaryPhysics: null, physicsEnabled: false });
    expect(state().primaryGameComponents).toEqual(state().allGameComponents.player);
  });

  it('leaves the data of a scene that was opened during Play alone', async () => {
    const engine = await playGame();
    state().setScript('player', 'onUpdate = 2', true);
    state().loadScene(scene('Other', [entity('player', script('other()'))]));
    await engine.tick();
    await stopGame(engine);
    expect(engine.sent).toEqual([]);
    expect(state().allScripts).toMatchObject({ player: { source: 'other()' } });
    expect(Object.keys(state().allGameComponents)).toEqual([]);
  });
});

describe('what the AI reads and edits after a reload (#10574)', () => {
  it('changes one property of an unselected sprite and keeps the rest', async () => {
    const engine = attachEngine();
    state().loadScene(SAVED);
    await engine.tick();
    const result = await handlers2d.set_sprite_tint({ entityId: 'hero', color: '#0000ff' }, { store: state() } as never);
    expect(result).toMatchObject({ success: true });
    expect(engine.payloads.at(-1)).toEqual({
      command: 'set_sprite_data', entityId: 'hero', textureAssetId: 'hero.png', colorTint: [0, 0, 1, 1], flipX: true, flipY: false,
      customSize: [32, 48], sortingLayer: 'Foreground', sortingOrder: 7, anchor: 'BottomCenter',
    });
  });

  it('has the saved joints, reverb zones and terrain', async () => {
    const engine = attachEngine();
    state().loadScene(SAVED);
    await engine.tick();
    expect(await handlers2d.list_joints_2d({}, { store: state() } as never)).toEqual({
      success: true,
      result: {
        count: 1,
        joints: [{
          entityId: 'hero', targetEntityId: 'cart', jointType: 'spring', restLength: 2.5, stiffness: 60, damping: 0.75,
          localAnchor1: [0.5, -0.5], localAnchor2: [0, 1],
        }],
      },
    });
    expect(state()).toMatchObject({
      reverbZones: { cave: { shape: { type: 'sphere', radius: 9 }, preset: 'cave', wetMix: 0.8, priority: 4 } },
      reverbZonesEnabled: { cave: true },
      terrainData: { hills: { noiseType: 'simplex', heightScale: 12, resolution: 128 } },
    });
    state().newScene();
    const { sprites, joints2d, reverbZones, reverbZonesEnabled, terrainData } = state();
    expect([sprites, joints2d, reverbZones, reverbZonesEnabled, terrainData]).toEqual([{}, {}, {}, {}, {}]);
  });
});
