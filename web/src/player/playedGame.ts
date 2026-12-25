/**
 * A published game while it runs: gives the session the engine's events, the scene as the
 * state of the game, its screens, and the player's own (`gameSession.ts`).
 *
 * Calls that need a service of ours fail with a reason. There is no sound yet.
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
import { createGameDialogue } from '@/lib/dialogue/gameDialogue';
import { DIALOGUE_SCENE_KEY, GAME_UI_SCENE_KEY, readSceneId } from '@/lib/scenes/sceneSetKeys';
import { readGameUi } from '@/lib/gameUi/readGameUi';
import { createUiRenderer, type Insets } from '@/lib/gameUi/uiRenderer';
import { readSceneScripts } from '@/lib/scripting/sceneScripts';
import type { PlayFrame } from '@/lib/scripting/scriptRunner';
import type { ScriptWorkerLike } from '@/lib/scripting/sandboxOrigin';
import { createGameSession, type GameLevel, type SessionScripts } from '@/lib/gameSession/gameSession';
import type { ScriptFailure } from '@/lib/play/playerMessages';
import type { GameCameraData, SceneTransitionConfig } from '@/stores/slices/types';
import { createLevels, type PlayedLevels } from './levels';
import { WorkerRefused, type LoadingWorker } from './lockedWorker';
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

/** What is different between the places where such a game runs. */
export interface PlayedGameHost {
  /** Where the game is, as in "Sound is not available in a published game". */
  place: string;
  loadWorker: () => LoadingWorker;
  /** The scenes of the game. Left out for one that has only the first. */
  levels?: PlayedLevels | undefined;
  /** Add to a frame what the engine does not know. */
  frame?: (frame: PlayFrame) => PlayFrame;
}

/** What the game needs of one scene. */
function openScene(scene: unknown) {
  const { scripts, tooLarge } = readSceneScripts(scene);
  return {
    scene,
    scripts,
    tooLarge,
    hasScripts: scripts.length > 0,
    sceneId: readSceneId(scene),
    ui: readGameUi(isRecord(scene) ? scene[GAME_UI_SCENE_KEY] : null, (message) => console.warn(`[Game] ${message}`)),
  };
}

export interface PlayedGame {
  /** The parts of the game's area that a notch covers. */
  setInsets: (insets: Insets) => void;
  /** Every event of the engine but its render errors. It takes no command while it reports. */
  onEvent: (type: string, payload: unknown) => void;
  /**
   * Wait until the scripts can start, which has to be before the engine plays. A game without any waits for nothing. `false` when
   * they cannot: the screen says why, and offers to play again.
   */
  ready: () => Promise<boolean>;
  /** Play from the beginning, because the visitor asked for it. */
  restart: () => void;
  /** The end. Nothing starts again after it. */
  stop: () => void;
}

/**
 * Begins to load the script worker at once, while the engine is still loading, for a game that has scripts.
 * @param scene The published scene.
 * @param game What the engine draws on, which has the keys while no menu is open.
 * @param getEngine The engine, once it runs.
 * @param failed The scripts cannot go on. The game has been stopped and the screen says so.
 */
export function createPlayedGame(
  scene: unknown, game: HTMLElement, getEngine: () => Pick<PlayEngineRuntime, 'handle_command'> | null, screen: Screen, failed: (reason: ScriptFailure) => void,
  { place, loadWorker, levels: given, frame = (same) => same }: PlayedGameHost,
): PlayedGame {
  const send = (command: string, payload: unknown) => getEngine()?.handle_command(command, payload);
  const frames = createPlayTickFrames();
  /** The visitor asked for the next start, and hears of it. A script that starts the game again says nothing. */
  let asked = false;
  let ended = false;
  let waits = 0;
  /** The worker of the next session, and the same one once it may be used. */
  let loading: LoadingWorker | null = null;
  let locked: ScriptWorkerLike | null = null;

  const first = openScene(scene);
  /** What the creator gave to an object of the scene that plays. */
  const componentsOf = (entityId: string) => {
    const { allGameComponents } = readPlayDataFromSceneData(current.scene);
    return Object.hasOwn(allGameComponents, entityId) ? allGameComponents[entityId] : [];
  };

  const levels = given && createLevels(given);
  const names = levels?.names ?? ['Main'];
  /** The scene that plays. */
  let current = { ...first, name: names[0] };
  const load = () => (loading ??= loadWorker());
  const dropWorker = () => {
    loading?.cancel();
    loading = null;
    locked = null;
  };

  /** @returns A function for the end of the wait. */
  const showSlow = () => {
    waits += 1;
    const slow = setTimeout(() => { if (!ended) screen.loading(true); }, SHOW_LOADING_AFTER_MS);
    return () => {
      clearTimeout(slow);
      waits -= 1;
      // A restart can wait for its scripts while a scene that nobody needs any more is still coming.
      if (waits === 0) screen.loading(false);
    };
  };

  const ready = async (): Promise<boolean> => {
    if (ended) return false;
    if (!current.hasScripts) return true;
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
    screen.scriptsStopped([]);
    screen.say('');
    screen.uncover(true);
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
    const { scene: played, scripts, tooLarge, name: sceneName } = current;
    // Read again for each session, because scripts change the cameras.
    const data = readPlayDataFromSceneData(played);
    const cameras: Record<string, GameCameraData> = data.allGameCameras;
    const cameraId = data.activeGameCameraId;
    let lines = 0;

    const log = (level: 'info' | 'warn' | 'error', message: string) => {
      if (lines > MAX_LOG_LINES) return;
      lines += 1;
      console[level](lines > MAX_LOG_LINES ? '[Game] More messages of this game are left out.' : `[Game] ${message}`);
    };
    const setGameCamera = (entityId: string, camera: GameCameraData) => {
      cameras[entityId] = camera;
      send('set_game_camera', buildSetGameCameraPayload(entityId, camera));
    };

    for (const entityId of tooLarge) log('error', `The script of "${entityId}" is too large to run.`);

    return {
      engine: { handle_command: (command, payload) => send(command, payload) },
      createWorker: () => worker,
      channels: (dispatchCommand) => ({
        physics: createPhysicsHandler({ dispatchCommand }),
        animation: createAnimationHandler({ dispatchCommand }),
        ai: unavailable(`forge.ai is not available in ${place}.`),
        asset: unavailable(`forge.asset is not available in ${place}.`),
        audio: unavailable(`Sound is not available in ${place} yet.`),
        leaderboard: unavailable(`forge.leaderboard is not available in ${place} yet.`),
        multiplayer: unavailable('forge.multiplayer is not available yet.'),
      }),
      game: {
        scripts: () => scripts.map((script) => ({ ...script, enabled: true })),
        // The engine reports each type with its first frame.
        entities: () => entitiesOf(played).flatMap(({ entityId, name }) =>
          (typeof entityId === 'string' ? [{ entityId, name: typeof name === 'string' ? name : '', type: 'unknown' }] : [])),
        scenes: () => ({ current: sceneName, all: names }),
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
        camera: (change) => {
          if (cameraId === null) return;
          setGameCamera(cameraId, { ...(cameras[cameraId] ?? { mode: 'thirdPersonFollow', targetEntity: null }), ...change });
        },
        cameraShake: (intensity, duration) => {
          if (cameraId !== null) send('camera_shake', { entityId: cameraId, intensity, duration });
        },
        // The score is shown by the scripts themselves, as in the editor.
        score: () => {},
        scriptsStopped: screen.scriptsStopped,
      },
      // The engine's report that the game has ended stops the runner at once (`onEvent`).
      hasEnded: () => false,
    };
  };

  const dialogue = createGameDialogue(isRecord(scene) ? scene[DIALOGUE_SCENE_KEY] : null, (message) => console.warn(`[Game] ${message}`));
  const session = createGameSession({
    send,
    dialogue,
    ui: () => current,
    scripts: () => {
      if (!current.hasScripts) return null;
      if (!locked) throw new Error('its scripts are not loaded');
      const worker = locked;
      // One worker is one session.
      loading = null;
      locked = null;
      return scriptsOf(worker);
    },
    ...(levels && {
      levels: {
        find: (name: string) => {
          const found = levels.find(name);
          if (!(found instanceof Promise)) return found;
          const done = showSlow();
          return found.finally(done);
        },
        enter: (next: GameLevel | null) => { current = next ? { ...openScene(next.scene), name: next.name } : { ...first, name: names[0] }; },
        refused: screen.notice,
        cover: (_name: string, transition: Partial<SceneTransitionConfig>) => screen.cover(transition),
      },
    }),
    restarting: () => { if (current.hasScripts) load(); },
    ready: async () => {
      screen.stopped(null);
      if (asked) screen.say(LOADING);
      const done = showSlow();
      const mayPlay = await ready();
      done();
      return mayPlay;
    },
    valueOfCollectible: (entityId) => valueOfCollectible(componentsOf(entityId)),
    begin: () => {
      screen.scriptsStopped([]);
      screen.hud([]);
      screen.won(false);
      screen.uncover();
      if (asked) screen.say(STARTED);
      asked = false;
      levels?.prepare(current.scripts.map(({ source }) => source));
    },
    // The announcement comes later, and only when the game has no end screen of its own.
    won: () => {},
    frame: () => {},
    report: (message) => console.warn(`[Game] ${message}`),
    failed: ({ reason }) => halted(reason),
    leave: () => {},
  });

  const endWins = session.onChange(() => screen.won(session.showsWin()));

  if (current.hasScripts) load();
  const renderer = createUiRenderer({
    root: document.getElementById('ui')!, game, session,
    // Only the browser's own full screen listens to Escape in a menu.
    escape: (inMenu) => {
      if (!inMenu) game.focus();
      return !inMenu;
    },
    // Not from a button of ours, which the visitor may be about to press.
    mayTakeFocusAtStart: (element) => element.id === 'status',
  });
  return {
    setInsets: renderer.setInsets,
    ready,
    restart: () => {
      if (ended) return;
      asked = true;
      session.restart();
    },
    stop: () => {
      ended = true;
      session.stop();
      endWins();
      renderer.destroy();
      frames.reset();
      dropWorker();
    },
    onEvent: (type, payload) => {
      if (type === 'ENGINE_MODE_CHANGED') {
        const mode = isRecord(payload) ? payload.mode : null;
        if (ended || typeof mode !== 'string') return;
        const wasPlaying = session.ui() !== null;
        // The engine forgets its last frame then, also in a pause, and sends a full one after it.
        if (mode !== 'play') frames.reset();
        // `forge.scene.reset()`, which goes back to the editor there.
        if (!session.engineMode(mode) && mode === 'edit' && wasPlaying) {
          screen.scriptsStopped([]);
          screen.uncover(true);
          screen.stopped('The game has ended.');
        }
        return;
      }
      if (type === 'RAYCAST2D_HIT') deliverRaycast2dAnswer(readRaycast2dHit(payload));
      if (type === 'RAYCAST2D_MISS') deliverRaycast2dAnswer(null);
      if (!isRecord(payload)) return;
      if (type === 'PLAYER_HEALTH_CHANGED') setPlayerHealth(payload);
      if (type === 'CHARACTER_GROUNDED_CHANGED' && typeof payload.entityId === 'string') {
        setCharacterGrounded(payload.entityId, payload.grounded === true);
      }
      const isPlaying = session.ui() !== null;
      if (type === 'PLAY_TICK_DELTA' && isPlaying) dialogue.nextFrame();
      if (type === 'PLAY_TICK_DELTA') session.tick(frame(frames.merge(payload as unknown as PlayTickDeltaPayload)));
      if (type === 'COLLISION_EVENT') {
        session.collision({ entityA: String(payload.entityA), entityB: String(payload.entityB), started: payload.started === true });
      }
      if (type === 'GAME_EVENT') {
        // A Dialogue Trigger names its conversation as the target.
        if (payload.eventName === 'dialogue_trigger' && typeof payload.targetEntityId === 'string' && isPlaying) {
          const { sourceEntityId } = payload;
          // The engine never fires such a trigger again in this game (#10732).
          const firesOnce = typeof sourceEntityId === 'string'
            && componentsOf(sourceEntityId).some((component) => component.type === 'dialogueTrigger' && component.dialogueTrigger.oneShot);
          dialogue.triggerDialogue(payload.targetEntityId, undefined, firesOnce ? sourceEntityId : undefined);
        }
        session.gameEvent({
          eventName: String(payload.eventName),
          sourceEntityId: typeof payload.sourceEntityId === 'string' ? payload.sourceEntityId : null,
          targetEntityId: typeof payload.targetEntityId === 'string' ? payload.targetEntityId : null,
        });
      }
    },
  };
}
