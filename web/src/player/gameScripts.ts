/**
 * Runs a published game's scripts: gives the script runner the engine's events, the scene
 * as the state of the game, and the player's screen (`scriptRunner.ts`).
 *
 * Calls that need a service of ours, or another scene, fail with a reason. There is no game
 * UI, dialogue or sound yet (PR 4 and PR 5 of the spec).
 */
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
import { startScriptRunner, type ScriptRunner } from '@/lib/scripting/scriptRunner';
import type { ScriptFailure } from '@/lib/play/playerMessages';
import type { GameCameraData } from '@/stores/slices/types';
import { createLockedWorker } from './lockedWorker';
import type { Screen } from './screen';

/** Lines that one session may write to the browser's console. */
const MAX_LOG_LINES = 200;

const TIMED_OUT = 'This game was stopped, because its script did not answer.';
const NOT_STARTED = 'This game was stopped, because its scripts could not be started safely.';

const unavailable = (reason: string): AsyncHandler => () => Promise.reject(new Error(reason));

type Fields = Record<string, unknown>;
const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const entitiesOf = (scene: unknown): Fields[] =>
  (isRecord(scene) && Array.isArray(scene.entities) ? scene.entities.filter(isRecord) : []);

export interface GameScripts {
  /** Every event of the engine but its render errors. It takes no command while it reports. */
  onEvent: (type: string, payload: unknown) => void;
  /** Play from the beginning. */
  restart: () => void;
  stop: () => void;
}

/**
 * @param scene The published scene, which the engine has accepted.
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

  const start = (): ScriptRunner => {
    // Read again for each session, because scripts change the cameras.
    const data = readPlayDataFromSceneData(scene);
    const cameras: Record<string, GameCameraData> = data.allGameCameras;
    const cameraId = data.activeGameCameraId;
    let won = false;
    let lines = 0;
    let reason: ScriptFailure = 'timeout';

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

    screen.hud([]);
    screen.won(false);
    const { scripts, tooLarge } = readSceneScripts(scene);
    for (const entityId of tooLarge) log('error', `The script of "${entityId}" is too large to run.`);

    return startScriptRunner({
      engine: { handle_command: (command, payload) => send(command, payload) },
      createWorker: (fail) => createLockedWorker('script-worker.js', (why) => {
        reason = why;
        fail(NOT_STARTED);
      }),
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
          // A scene does not hold these.
          spriteAnimators: {},
          animationStateMachines: {},
          setAdaptiveMusicIntensity: () => {},
          setGameCamera,
          setSpriteAnimator: () => {},
          setAnimationStateMachine: () => {},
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
        restartScene: restart,
        win: () => {
          if (won) return false;
          won = true;
          screen.won(true);
          return true;
        },
        // The score is shown by the scripts themselves, as in the editor.
        score: () => {},
        frame: () => {},
        failed: ({ notice }) => {
          runner = null;
          send('stop', {});
          screen.hud([]);
          screen.won(false);
          screen.stopped(reason === 'timeout' ? TIMED_OUT : notice);
          failed(reason);
        },
      },
    });
  };

  const stop = () => {
    runner?.stop();
    runner = null;
    frames.reset();
  };
  function restart() {
    if (playAgain) return;
    playAgain = true;
    // The engine puts the scene back when it stops, and reports when it has.
    if (runner) send('stop', {});
    else begin();
  }
  const begin = () => {
    playAgain = false;
    screen.stopped(null);
    send('play', {});
  };

  return {
    restart,
    stop,
    onEvent: (type, payload) => {
      if (type === 'ENGINE_MODE_CHANGED') {
        const mode = isRecord(payload) ? payload.mode : null;
        if (mode === 'play' && !runner) runner = start();
        if (mode === 'edit') {
          const wasPlaying = runner !== null;
          stop();
          // Not from inside the engine's own report.
          if (playAgain) setTimeout(begin);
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
        if (payload.eventName === 'game_win') screen.won(true);
        runner.gameEvent({
          eventName: String(payload.eventName),
          sourceEntityId: typeof payload.sourceEntityId === 'string' ? payload.sourceEntityId : null,
          targetEntityId: typeof payload.targetEntityId === 'string' ? payload.targetEntityId : null,
        });
      }
    },
  };
}
