/**
 * Runs a published game's scripts: gives the script runner the engine's events, the scene
 * as the state of the game, and the player's screen (`scriptRunner.ts`).
 *
 * Calls that need a service of ours, or another scene, fail with a reason. There is no game
 * UI, dialogue or sound yet (PR 4 and PR 5 of the spec).
 */
import { setPlayerHealth } from '@/lib/gameSession/playerHealth';
import { valueOfCollectible } from '@/lib/gameSession/collectibles';
import { withTimeout } from '@/lib/async/withTimeout';
import { PLAYER_SCRIPTS_LOAD_TIMEOUT_MS } from '@/lib/config/timeouts';
import { buildSetGameCameraPayload } from '@/lib/game/gameCameraPayload';
import type { PlayEngineRuntime } from '@/lib/engine/loadPlayEngine';
import { readPlayDataFromSceneData } from '@/lib/scenes/scenePlayData';
import type { AsyncHandler } from '@/lib/scripting/asyncChannelRouter';
import { createAnimationHandler, createPhysicsHandler } from '@/lib/scripting/channels';
import { setCharacterGrounded } from '@/lib/scripting/groundedRegistry';
import { handleLocalScriptCommand } from '@/lib/scripting/localScriptCommands';
import { createPlayTickFrames, type PlayTickDeltaPayload } from '@/lib/scripting/playTickFrames';
import { deliverRaycast2dAnswer, readRaycast2dHit } from '@/lib/scripting/raycast2dRegistry';
import { readSceneScripts } from '@/lib/scripting/sceneScripts';
import type { ScriptWorkerLike } from '@/lib/scripting/sandboxOrigin';
import { createGameSession, type SessionScripts } from '@/lib/gameSession/gameSession';
import type { ScriptFailure } from '@/lib/play/playerMessages';
import { readSpriteAnimationFromSceneData } from '@/lib/sprite/spriteAnimationWire';
import type { GameCameraData } from '@/stores/slices/types';
import { loadLockedWorker, WorkerRefused, type LoadingWorker } from './lockedWorker';
import { LOADING, STARTED, type Screen } from './screen';

/** Lines that one session may write to the browser's console. */
const MAX_LOG_LINES = 200;

/** Loading that takes less than this is not shown. */
const SHOW_LOADING_AFTER_MS = 300;

const WORDS: Record<ScriptFailure, string> = {
  timeout: 'This game was stopped, because its script did not answer.',
  flood: 'This game was stopped, because its script asked for too much at once.',
  restarts: 'This game was stopped, because it kept starting again.',
  worker: 'This game could not be loaded completely. Check your connection and try again, or reload the page.',
  unprotected: 'This game was stopped, because its scripts could not be started safely.',
  start: 'This game could not be started. Try again, or reload the page.',
};

const unavailable = (reason: string): AsyncHandler => () => Promise.reject(new Error(reason));

type Fields = Record<string, unknown>;
const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const entitiesOf = (scene: unknown): Fields[] =>
  (isRecord(scene) && Array.isArray(scene.entities) ? scene.entities.filter(isRecord) : []);

export interface GameScripts {
  /** Every event of the engine but its render errors. It takes no command while it reports. */
  onEvent: (type: string, payload: unknown) => void;
  /**
   * Wait until the scripts can start, which has to be before the engine plays. `false` when
   * they cannot: the screen says why, and offers to play again.
   */
  ready: () => Promise<boolean>;
  /** Play from the beginning, because the visitor asked for it. */
  restart: () => void;
  /** The end. Nothing starts again after it. */
  stop: () => void;
}

/**
 * Begins to load the script worker at once, while the engine is still loading.
 * @param scene The published scene.
 * @param getEngine The engine, once it runs.
 * @param failed The scripts cannot go on. The game has been stopped and the screen says so.
 */
export function createGameScripts(
  scene: unknown, getEngine: () => Pick<PlayEngineRuntime, 'handle_command'> | null, screen: Screen, failed: (reason: ScriptFailure) => void,
): GameScripts {
  const send = (command: string, payload: unknown) => getEngine()?.handle_command(command, payload);
  const frames = createPlayTickFrames();
  /** The visitor asked for the next start, and hears of it. A script that starts the game again says nothing. */
  let asked = false;
  let ended = false;
  /** The worker of the next session, and the same one once it may be used. */
  let loading: LoadingWorker | null = null;
  let locked: ScriptWorkerLike | null = null;

  const load = () => (loading ??= loadLockedWorker('script-worker.js'));
  const dropWorker = () => {
    loading?.cancel();
    loading = null;
    locked = null;
  };

  const ready = async (): Promise<boolean> => {
    if (ended) return false;
    const mine = load();
    try {
      const worker = await withTimeout(mine.ready, PLAYER_SCRIPTS_LOAD_TIMEOUT_MS, 'Script worker');
      if (ended || loading !== mine) return false;
      locked = worker;
      return true;
    } catch (error) {
      if (!ended && loading === mine) halt(error instanceof WorkerRefused ? error.reason : 'worker');
      return false;
    }
  };

  /** Say why the game ended, from where the visitor can play again. */
  function halted(reason: ScriptFailure) {
    dropWorker();
    screen.hud([]);
    screen.won(false);
    screen.say('');
    screen.stopped(WORDS[reason]);
    failed(reason);
  }
  /** End the game before its scripts have started. */
  function halt(reason: ScriptFailure) {
    session.stop();
    // Not from inside the engine's own report, which this can be.
    setTimeout(() => { if (!ended) send('stop', {}); });
    halted(reason);
  }

  const scriptsOf = (worker: ScriptWorkerLike): SessionScripts => {
    // Read again for each session, because scripts change the cameras.
    const data = readPlayDataFromSceneData(scene);
    const cameras: Record<string, GameCameraData> = data.allGameCameras;
    const cameraId = data.activeGameCameraId;
    const { spriteAnimators, animationStateMachines } = readSpriteAnimationFromSceneData(scene);
    let lines = 0;

    const log = (level: 'info' | 'warn' | 'error', message: string) => {
      if (lines > MAX_LOG_LINES) return;
      lines += 1;
      console[level](lines > MAX_LOG_LINES ? '[Game] More messages of this game are left out.' : `[Game] ${message}`);
    };
    const said = new Set<string>();
    const sayOnce = (message: string) => {
      if (said.has(message)) return;
      said.add(message);
      log('warn', message);
    };
    const setGameCamera = (entityId: string, camera: GameCameraData) => {
      cameras[entityId] = camera;
      send('set_game_camera', buildSetGameCameraPayload(entityId, camera));
    };

    const { scripts, tooLarge } = readSceneScripts(scene);
    for (const entityId of tooLarge) log('error', `The script of "${entityId}" is too large to run.`);

    return {
      engine: { handle_command: (command, payload) => send(command, payload) },
      createWorker: () => worker,
      channels: (dispatchCommand) => ({
        physics: createPhysicsHandler({ dispatchCommand }),
        animation: createAnimationHandler({ dispatchCommand }),
        ai: unavailable('forge.ai is not available in a published game.'),
        asset: unavailable('forge.asset is not available in a published game.'),
        audio: unavailable('Sound is not available in a published game yet.'),
        leaderboard: unavailable('forge.leaderboard is not available in a published game yet.'),
        multiplayer: unavailable('forge.multiplayer is not available yet.'),
      }),
      game: {
        scripts: () => scripts.map((script) => ({ ...script, enabled: true })),
        // The engine reports each type with its first frame.
        entities: () => entitiesOf(scene).flatMap(({ entityId, name }) =>
          (typeof entityId === 'string' ? [{ entityId, name: typeof name === 'string' ? name : '', type: 'unknown' }] : [])),
        scenes: () => ({ current: 'Main', all: ['Main'] }),
        localization: () => ({ locales: {}, sourceLocale: 'en', previewLocale: null }),
        skeletons2d: () => data.skeletons2d,
        tilemaps: () => data.tilemaps,
        physics2d: () => data.physics2d,
      },
      output: {
        log: ({ level, message }) => log(level, message),
        localCommand: (command, payload) => handleLocalScriptCommand(command, payload, () => ({
          primaryId: null,
          activeGameCameraId: cameraId,
          allGameCameras: cameras,
          spriteAnimators,
          animationStateMachines,
          // A scene does not hold it.
          setAdaptiveMusicIntensity: () => {},
          setGameCamera,
          setSpriteAnimator: (entityId, animator) => {
            spriteAnimators[entityId] = animator;
            send('set_sprite_animator', { entityId, ...animator });
          },
          setAnimationParam: (entityId, name, param) => refusalOf(send('set_animation_param', { entityId, name, param })) === null,
        })),
        hud: screen.hud,
        camera: (change) => {
          if (cameraId === null) return;
          setGameCamera(cameraId, { ...(cameras[cameraId] ?? { mode: 'thirdPersonFollow', targetEntity: null }), ...change });
        },
        cameraShake: (intensity, duration) => {
          if (cameraId !== null) send('camera_shake', { entityId: cameraId, intensity, duration });
        },
        loadScene: () => sayOnce('forge.scene.load does not work in a published game yet: it has only the scene that was open when it was published.'),
        // The score is shown by the scripts themselves, as in the editor.
        score: () => {},
      },
      // The engine's report that the game has ended stops the runner at once (`onEvent`).
      hasEnded: () => false,
    };
  };

  const session = createGameSession({
    send,
    ui: () => ({ ui: null, sceneId: null }),
    scripts: () => {
      if (!locked) throw new Error('its scripts are not loaded');
      const worker = locked;
      // One worker is one session.
      loading = null;
      locked = null;
      return scriptsOf(worker);
    },
    restarting: () => void load(),
    ready: async () => {
      screen.stopped(null);
      if (asked) screen.say(LOADING);
      const slow = setTimeout(() => screen.loading(true), SHOW_LOADING_AFTER_MS);
      const mayPlay = await ready();
      clearTimeout(slow);
      screen.loading(false);
      return mayPlay;
    },
    valueOfCollectible: (entityId) => {
      const { allGameComponents } = readPlayDataFromSceneData(scene);
      return valueOfCollectible(Object.hasOwn(allGameComponents, entityId) ? allGameComponents[entityId] : []);
    },
    begin: () => {
      screen.hud([]);
      screen.won(false);
      if (asked) screen.say(STARTED);
      asked = false;
    },
    won: () => screen.won(true),
    frame: () => {},
    report: (message) => console.warn(`[Game] ${message}`),
    failed: ({ reason }) => halted(reason),
    leave: () => {},
  });

  load();
  return {
    ready,
    restart: () => {
      if (ended) return;
      asked = true;
      session.restart();
    },
    stop: () => {
      ended = true;
      session.stop();
      frames.reset();
      dropWorker();
    },
    onEvent: (type, payload) => {
      if (type === 'ENGINE_MODE_CHANGED') {
        const mode = isRecord(payload) ? payload.mode : null;
        if (ended || typeof mode !== 'string') return;
        const wasPlaying = session.ui() !== null;
        if (mode === 'edit') frames.reset();
        // `forge.scene.reset()`, which goes back to the editor there.
        if (!session.engineMode(mode) && mode === 'edit' && wasPlaying) screen.stopped('The game has ended.');
        return;
      }
      if (type === 'RAYCAST2D_HIT') deliverRaycast2dAnswer(readRaycast2dHit(payload));
      if (type === 'RAYCAST2D_MISS') deliverRaycast2dAnswer(null);
      if (!isRecord(payload)) return;
      if (type === 'PLAYER_HEALTH_CHANGED') setPlayerHealth(payload);
      if (type === 'CHARACTER_GROUNDED_CHANGED' && typeof payload.entityId === 'string') {
        setCharacterGrounded(payload.entityId, payload.grounded === true);
      }
      if (type === 'PLAY_TICK_DELTA') session.tick(frames.merge(payload as unknown as PlayTickDeltaPayload));
      if (type === 'COLLISION_EVENT') {
        session.collision({ entityA: String(payload.entityA), entityB: String(payload.entityB), started: payload.started === true });
      }
      if (type === 'GAME_EVENT') {
        session.gameEvent({
          eventName: String(payload.eventName),
          sourceEntityId: typeof payload.sourceEntityId === 'string' ? payload.sourceEntityId : null,
          targetEntityId: typeof payload.targetEntityId === 'string' ? payload.targetEntityId : null,
        });
      }
    },
  };
}
