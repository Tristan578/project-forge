/**
 * Runs a published game's scripts: gives the script runner the engine's events, the scene
 * as the state of the game, and the player's screen (`scriptRunner.ts`).
 *
 * Calls that need a service of ours, or another scene, fail with a reason. There is no game
 * UI, dialogue or sound yet (PR 4 and PR 5 of the spec).
 */
import { withTimeout } from '@/lib/async/withTimeout';
import { PLAYER_SCRIPTS_LOAD_TIMEOUT_MS } from '@/lib/config/timeouts';
import { refusalOf } from '@/lib/engine/playSceneLoad';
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
import { startScriptRunner, type ScriptRunner } from '@/lib/scripting/scriptRunner';
import type { ScriptFailure } from '@/lib/play/playerMessages';
import { readSpriteAnimationFromSceneData } from '@/lib/sprite/spriteAnimationWire';
import type { GameCameraData } from '@/stores/slices/types';
import { loadLockedWorker, WorkerRefused, type LoadingWorker } from './lockedWorker';
import { LOADING, STARTED, type Screen } from './screen';

/** Lines that one session may write to the browser's console. */
const MAX_LOG_LINES = 200;

/** A restart that a script asks for this soon after the start is one of a row, and this many in a row end the game. */
const QUICK_RESTART_MS = 1000;
const MAX_QUICK_RESTARTS = 5;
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
  let runner: ScriptRunner | null = null;
  let playAgain = false;
  /** The visitor asked for the next start, and hears of it. A script that starts the game again says nothing. */
  let asked = false;
  let ended = false;
  let won = false;
  let startedAt = 0;
  let quickRestarts = 0;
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

  /** End the game with a message, from which the visitor can play again. */
  function halt(reason: ScriptFailure) {
    endSession();
    dropWorker();
    playAgain = false;
    // Not from inside the engine's own report, which this can be.
    setTimeout(() => { if (!ended) send('stop', {}); });
    screen.hud([]);
    screen.won(false);
    screen.say('');
    screen.stopped(WORDS[reason]);
    failed(reason);
  }

  const start = (worker: ScriptWorkerLike): ScriptRunner => {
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

    won = false;
    screen.hud([]);
    screen.won(false);
    const { scripts, tooLarge } = readSceneScripts(scene);
    for (const entityId of tooLarge) log('error', `The script of "${entityId}" is too large to run.`);

    return startScriptRunner({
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
        uiScreen: () => sayOnce('Game UI is not available in a published game yet.'),
        uiWidget: () => sayOnce('Game UI is not available in a published game yet.'),
        camera: (change) => {
          if (cameraId === null) return;
          setGameCamera(cameraId, { ...(cameras[cameraId] ?? { mode: 'thirdPersonFollow', targetEntity: null }), ...change });
        },
        cameraShake: (intensity, duration) => {
          if (cameraId !== null) send('camera_shake', { entityId: cameraId, intensity, duration });
        },
        loadScene: () => sayOnce('forge.scene.load does not work in a published game yet: it has only the scene that was open when it was published.'),
        restartScene: () => {
          if (playAgain) return;
          quickRestarts = performance.now() - startedAt < QUICK_RESTART_MS ? quickRestarts + 1 : 0;
          if (quickRestarts >= MAX_QUICK_RESTARTS) halt('restarts');
          else playFromStart();
        },
        win,
        // The score is shown by the scripts themselves, as in the editor.
        score: () => {},
        frame: () => {},
        failed: ({ reason }) => halt(reason),
      },
      // The engine's report that the game has ended stops the runner at once (`onEvent`).
      hasEnded: () => false,
    });
  };

  /** Returns `false` when the game was already won, by a script or by the engine. */
  function win(): boolean {
    if (won) return false;
    won = true;
    screen.won(true);
    return true;
  }
  function endSession() {
    runner?.stop();
    runner = null;
    frames.reset();
  }
  function playFromStart() {
    if (playAgain || ended) return;
    playAgain = true;
    load();
    // The engine puts the scene back when it stops, and reports when it has.
    if (runner) send('stop', {});
    else void begin();
  }
  async function begin() {
    screen.stopped(null);
    if (asked) screen.say(LOADING);
    const slow = setTimeout(() => screen.loading(true), SHOW_LOADING_AFTER_MS);
    const mayPlay = await ready();
    clearTimeout(slow);
    screen.loading(false);
    if (!mayPlay) return;
    playAgain = false;
    try {
      const refusal = refusalOf(send('play', {}));
      if (refusal === null) {
        if (asked) screen.say(STARTED);
        asked = false;
        return;
      }
      console.error('[SpawnForge player] The engine refused to play again:', refusal);
    } catch (error) {
      console.error('[SpawnForge player] The engine could not play again:', error);
    }
    halt('start');
  }

  load();
  return {
    ready,
    restart: () => {
      quickRestarts = 0;
      asked = true;
      playFromStart();
    },
    stop: () => {
      ended = true;
      endSession();
      dropWorker();
    },
    onEvent: (type, payload) => {
      if (type === 'ENGINE_MODE_CHANGED') {
        const mode = isRecord(payload) ? payload.mode : null;
        if (mode === 'play' && !runner && !ended) {
          startedAt = performance.now();
          try {
            if (!locked) throw new Error('its scripts are not loaded');
            const worker = locked;
            // One worker is one session.
            loading = null;
            locked = null;
            runner = start(worker);
          } catch (error) {
            console.error('[SpawnForge player] The scripts could not be started:', error);
            halt('start');
          }
        }
        if (mode === 'edit') {
          const wasPlaying = runner !== null;
          endSession();
          // Not from inside the engine's own report.
          if (playAgain && wasPlaying) setTimeout(() => void begin());
          // `forge.scene.reset()`, which goes back to the editor there.
          else if (wasPlaying) screen.stopped('The game has ended.');
        }
        return;
      }
      if (type === 'RAYCAST2D_HIT') deliverRaycast2dAnswer(readRaycast2dHit(payload));
      if (type === 'RAYCAST2D_MISS') deliverRaycast2dAnswer(null);
      if (!isRecord(payload)) return;
      if (type === 'CHARACTER_GROUNDED_CHANGED' && typeof payload.entityId === 'string') {
        setCharacterGrounded(payload.entityId, payload.grounded === true);
      }
      if (!runner) return;
      if (type === 'PLAY_TICK_DELTA') runner.tick(frames.merge(payload as unknown as PlayTickDeltaPayload));
      if (type === 'COLLISION_EVENT') {
        runner.collision({ entityA: String(payload.entityA), entityB: String(payload.entityB), started: payload.started === true });
      }
      if (type === 'GAME_EVENT') {
        // The scripts hear of it once, whether they or the engine won first.
        if (payload.eventName === 'game_win' && !win()) return;
        runner.gameEvent({
          eventName: String(payload.eventName),
          sourceEntityId: typeof payload.sourceEntityId === 'string' ? payload.sourceEntityId : null,
          targetEntityId: typeof payload.targetEntityId === 'string' ? payload.targetEntityId : null,
        });
      }
    },
  };
}
