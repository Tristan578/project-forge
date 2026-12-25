/**
 * One running game, from Play to Stop: its screens and the values they show, its scripts
 * when it has any, winning, and starting again.
 *
 * A plain module, used by the editor's Play and by the player of published games. What is
 * different between the two comes in as a {@link GameSessionHost}.
 */
import type { DialogueRuntime } from '@/lib/dialogue/runtime';
import { scriptDialogue } from '@/lib/scripting/dialogueBridge';
import { showsInScene } from '@/lib/ui/screenScenes';
import { refusalOf } from '@/lib/engine/playSceneLoad';
import { createGameScreens, type GameScreens } from '@/lib/gameUi/gameScreens';
import { createGameState, type GameState } from '@/lib/gameUi/gameState';
import { getPlayerHealth, onPlayerHealth } from './playerHealth';
import type { StateValue } from '@/lib/gameUi/values';
import { MAX_SCREENS, MAX_WIDGETS, withinLimits } from '@/lib/gameUi/limits';
import { describeScreens, keysOfScreens, MAX_HEALTH, showsHealth } from '@/lib/gameUi/widgetValues';
import {
  startScriptRunner,
  type Dispatch, type PlayFrame, type ScriptCollisionEvent, type ScriptGameEvent, type ScriptRunner,
  type ScriptRunnerFailure, type ScriptRunnerHost, type ScriptRunnerOutput,
} from '@/lib/scripting/scriptRunner';
import type { SceneTransitionConfig } from '@/stores/slices/types';
import type { GameUIData } from '@/stores/uiBuilderTypes';

/** How long the engine may take to stop, and to play again. */
export const RESTART_TIMEOUT_MS = 5000;
/** The same for another scene, which the engine has to make first. A thousand objects take seconds on a slow device. */
export const LEVEL_TIMEOUT_MS = 30_000;
/** A restart that a script asks for this soon after the start is one of a row, and this many in a row end the game. */
export const QUICK_RESTART_MS = 1000;
/** By then the engine has reported the health of the player, if they have any. */
export const HEALTH_DUE_MS = 1000;
const NO_HEALTH = 'A health bar is hidden, because the player has no health. Add a Health component to the object with the Character Controller, or set "health" with forge.state in a script.';
/** So many frames without health are the end of a player. */
export const FRAMES_WITHOUT_HEALTH = 3;
/** How long scripts have to show an end screen of their own after a win. */
export const SHOW_WIN_AFTER_MS = 300;
export const MAX_QUICK_RESTARTS = 5;
/** A script can make up names of scenes. After so many the author hears of no more. */
const MAX_REFUSED_LEVELS = 20;

const NO_LEVELS = 'forge.scene.load does not work in published and exported games yet: they have only the scene that was open when they were made.';
const NO_SCREENS = 'This game has no menus or HUDs here.';

/** Why a game ended by itself. `restarts`: it kept starting again. `start`: the engine did not play. */
export interface SessionFailure {
  reason: ScriptRunnerFailure['reason'] | 'restarts' | 'start';
  /** For the person. */
  notice: string;
  /** For the script console. */
  log: string;
}

/** The scripts of a game. The session answers the rest of the output itself. */
export type SessionScripts = Omit<ScriptRunnerHost, 'output' | 'ui' | 'dialogue'> & {
  output: Omit<ScriptRunnerOutput, 'uiScreen' | 'uiWidget' | 'uiState' | 'loadScene' | 'restartScene' | 'win' | 'frame' | 'failed'>;
};

/** Another scene than the one that Play started with. */
export interface GameLevel {
  name: string;
  /** What is in its file. */
  scene: unknown;
}

/** What a game has under the name of a scene. */
export type FoundLevel = { level: GameLevel | null } | string;

export interface GameSessionHost {
  /** Send a command to the engine. */
  send: Dispatch;
  /** What the author made, and the scene that plays. Read for each start. */
  ui: () => { ui: Pick<GameUIData, 'screens'> | null; sceneId: string | null };
  /** `null` for a game without scripts, which then needs no worker. Read for each start. */
  scripts: () => SessionScripts | null;
  /**
   * The conversations of the game. The host lets them start for triggers, which the engine can
   * report before the session has started, and gives them each frame.
   */
  dialogue?: DialogueRuntime;
  /** Wait for what the next start needs. Returns `false` when it cannot start: the host has said why. */
  ready?: () => Promise<boolean>;
  /** A game starts. Forget what the last one left, which `again` says there was. */
  begin: (again: boolean, score: number) => void;
  /** The other scenes of the game. Left out where there are none. */
  levels?: {
    /**
     * The scene with this name, for `forge.scene.load`. `level` is `null` for the one that Play
     * started with. A text says why it cannot be played. The game stands still while a promise
     * waits, and goes on when it is rejected.
     */
    find: (name: string) => FoundLevel | Promise<FoundLevel>;
    /** From now on `ui`, `scripts` and `valueOfCollectible` are about this level, or about the scene that Play started with. */
    enter: (level: GameLevel | null) => void;
    /** Tell the person that a scene cannot be played. The script console says so as well. */
    refused: (message: string) => void;
    /** Cover the game for the change to another scene. Resolves when it is covered. */
    cover: (name: string, transition: Partial<SceneTransitionConfig>) => Promise<void>;
  };
  /** The game starts again, and the engine goes through Edit. What follows the last game has to end. */
  restarting?: () => void;
  /** The game was won. */
  won: () => void;
  /** How much the score grows when this object is collected. */
  valueOfCollectible: (entityId: string) => number;
  /** Each full frame of the engine, and the time in the game. */
  frame: (frame: PlayFrame, elapsedMs: number) => void;
  /** Tell the author about a problem, once for each. */
  report: (message: string) => void;
  /** The game cannot go on, and has been stopped. */
  failed: (failure: SessionFailure) => void;
  /** The engine is in Edit and does not report it again: the restart that it was in has ended. */
  leave: () => void;
}

/** What the screens are drawn from. A new one for each start. */
export interface SessionUi {
  screens: GameScreens;
  state: Pick<GameState, 'get'>;
}

export interface GameSession {
  /**
   * The engine is in another mode.
   * @returns Whether that is part of a restart, which is not a Stop.
   */
  engineMode: (mode: string) => boolean;
  isRestarting: () => boolean;
  /** The game stands still because of a menu, and not because the person paused it. */
  isPausedByMenu: () => boolean;
  /** The game was won, and has shown no menu of its own since. */
  showsWin: () => boolean;
  tick: (frame: PlayFrame) => void;
  collision: (event: ScriptCollisionEvent) => void;
  gameEvent: (event: ScriptGameEvent) => void;
  /** Play from the beginning, in the first scene, because the visitor asked for it. */
  restart: () => void;
  /** End a restart that is under way, and anything else that runs. The session can start again. */
  stop: () => void;
  /** `null` while no game runs. */
  ui: () => SessionUi | null;
  /** Called when something on the screens is different. Returns a function that ends it. */
  onChange: (listener: () => void) => () => void;
  /** The conversation that is open, and can go on. `null` also while the person has paused the game. */
  conversation: () => DialogueRuntime | null;
  /** The visitor changed a value. Returns `false` when the game does not take it now. */
  write: (key: string, value: unknown) => boolean;
  /** The visitor pressed a button with this action. Returns `false` when the game does not take it now. */
  press: (action: unknown) => boolean;
  /** Tell the author about a problem, once for each game. */
  report: (message: string) => void;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

export function createGameSession(host: GameSessionHost): GameSession {
  /** `stopping`: a restart waits for the engine to stop. `starting`: it waits for the engine to play. */
  let phase: 'idle' | 'playing' | 'stopping' | 'starting' = 'idle';
  let paused = false;
  /** The engine reported Edit last. */
  let inEdit = false;
  let runner: ScriptRunner | null = null;
  let ui: SessionUi | null = null;
  let state: GameState | null = null;
  let post: ((message: object) => void) | null = null;
  /** What has changed on the screens since the scripts last heard of them. */
  let screenNews: (() => object | null) | null = null;
  let won = false;
  /** What the player has collected, or what a script has said last. */
  let score = 0;
  /** Ends the listening to the health of the player. */
  let endHealth = () => {};
  let endDialogue = () => {};
  /** The pause is that of a menu, and closing it ends the pause. */
  let pausedByMenu = false;
  /** The engine has reported that pause. */
  let menuPauseSeen = false;
  /** The game was paused for the menu that is open, or need not be. */
  let menuIsHandled = false;
  /** The win is announced, unless the game does that itself with a menu. */
  let winShown = false;
  let winTimer: ReturnType<typeof setTimeout> | undefined;
  /** Menus that were open at the win, such as an inventory. The announcement waits until they close. `null` before a win. */
  let menusAtWin: Set<string> | null = null;
  let winMayShow = false;
  /** The game has shown an end screen of its own. */
  let hasEndScreen = false;
  let healthTimer: ReturnType<typeof setTimeout> | undefined;
  /** The player has had health in this game. */
  let wasAlive = false;
  let hasLost = false;
  /** The author's own Game Over screen has opened. A later win does not change that. */
  let lostScreenShown = false;
  /** Frames since then in which they had none. */
  let framesWithout = 0;
  /** Opens the screens that the author has chosen for a moment, and returns whether there are any. */
  let openFor: ((moment: 'showOnWin' | 'showOnNoHealth') => boolean) | null = null;
  let pauseTimer: ReturnType<typeof setTimeout> | undefined;
  let startedAt = 0;
  let quickRestarts = 0;
  /** The scene that runs, or `null` for the one that Play started with. */
  let level: GameLevel | null = null;
  /** What the last scene hands on to the next. */
  let handedOn: { score: number; state: string } | null = null;
  /** Another scene comes as soon as the game is covered. */
  let isLeaving = false;
  /** Scenes that cannot be played. A script can ask again in every frame. */
  const refusedLevels = new Set<string>();
  let elapsed = 0;
  let lastFrame: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Grows when a wait is over, so that what it waited for does nothing any more. */
  let attempt = 0;
  const listeners = new Set<() => void>();
  const isPlaying = () => phase === 'playing';
  const takesInput = () => isPlaying() && (!paused || pausedByMenu);
  const sendPause = (command: 'pause' | 'resume') => {
    try {
      const refusal = refusalOf(host.send(command, {}));
      if (refusal !== null) console.error(`[GameSession] The engine refused to ${command}:`, refusal);
    } catch (error) {
      console.error(`[GameSession] The engine could not ${command}:`, error);
    }
  };
  /**
   * Pause while a menu that asks for it is open. The person has the last word: their own pause
   * stays when the menu closes, and a game that they resume behind it is not paused again.
   */
  const followMenus = () => {
    if (!isPlaying()) return;
    if (!ui?.screens.open().some(({ pausesGame }) => pausesGame)) {
      menuIsHandled = false;
      if (!pausedByMenu) return;
      // At once, because another menu can open before the engine answers.
      pausedByMenu = menuPauseSeen = paused = false;
      sendPause('resume');
      return;
    }
    if (menuIsHandled) return;
    menuIsHandled = true;
    if (paused) return;
    pausedByMenu = true;
    menuPauseSeen = false;
    sendPause('pause');
  };
  const openMenus = () => (ui?.screens.open() ?? []).filter(({ blockInput }) => blockInput).map(({ id }) => id);
  const followWin = () => {
    if (!menusAtWin) return;
    const menus = openMenus();
    if (menus.some((id) => !menusAtWin?.has(id))) hasEndScreen = true;
    // One that opens again later is new.
    for (const id of menusAtWin) if (!menus.includes(id)) menusAtWin.delete(id);
    winShown = winMayShow && !hasEndScreen && menus.length === 0;
  };
  const changed = () => {
    followWin();
    for (const listener of listeners) listener();
    // Not from inside the engine's own report, which this can be, and once for all of a task.
    clearTimeout(pauseTimer);
    pauseTimer = setTimeout(followMenus);
  };
  const setScore = (next: number) => {
    if (next === score) return;
    score = next;
    changed();
  };

  /** Draw again, for what does not change the screens of the game itself. */
  const redraw = () => { for (const listener of listeners) listener(); };
  const endRun = () => {
    host.dialogue?.resetRuntime(handedOn !== null);
    endDialogue();
    attempt += 1;
    isLeaving = false;
    clearTimeout(timer);
    clearTimeout(pauseTimer);
    clearTimeout(winTimer);
    pausedByMenu = false;
    menuIsHandled = false;
    clearTimeout(healthTimer);
    menusAtWin = null;
    winShown = winMayShow = hasEndScreen = wasAlive = hasLost = lostScreenShown = false;
    framesWithout = 0;
    openFor = null;
    endHealth();
    runner?.stop();
    runner = null;
    post = null;
    screenNews = null;
    state = null;
  };
  const enter = (next: GameLevel | null) => {
    if (next === level) return;
    level = next;
    host.levels?.enter(next);
  };
  const clear = () => {
    endRun();
    phase = 'idle';
    paused = false;
    ui = null;
    handedOn = null;
    enter(null);
    changed();
  };

  /** Send the engine out of Play, unless it is not there. Not from inside its own report, which this can be. */
  const stopEngine = () => {
    if (inEdit) return host.leave();
    setTimeout(() => {
      if (phase !== 'idle' || inEdit) return;
      try {
        // Its answer sets the mode. An editor that shows Edit while the engine plays loses work (#10615).
        const refusal = refusalOf(host.send('stop', {}));
        if (refusal !== null) console.error('[GameSession] The engine refused to stop:', refusal);
      } catch (error) {
        console.error('[GameSession] The engine could not stop:', error);
      }
    });
  };
  const fail = (failure: SessionFailure) => {
    clear();
    stopEngine();
    host.failed(failure);
  };
  const failToStart = () => fail({
    reason: 'start',
    notice: `${level ? `The scene "${level.name}"` : 'The game'} could not be started${level ? '' : ' again'}. Press Play to try again.`,
    log: `The engine did not start ${level ? `the scene "${level.name}"` : 'the game again'}. Play mode stopped.`,
  });
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(failToStart, level ? LEVEL_TIMEOUT_MS : RESTART_TIMEOUT_MS);
  };

  /** Returns `false` when the game was already won, by a script or by the engine. */
  const win = (): boolean => {
    if (won) return false;
    won = true;
    host.won();
    // Its scripts hear of the win and may open a screen for it.
    menusAtWin = new Set(openMenus());
    if (lostScreenShown || openFor?.('showOnWin')) hasEndScreen = true;
    winTimer = setTimeout(() => {
      winMayShow = true;
      changed();
    }, SHOW_WIN_AFTER_MS);
    return true;
  };

  /**
   * Whether the player has just lost the last of their health. The engine takes a frame to put
   * back a player who respawns, so one frame without health is not the end.
   */
  const followHealth = () => {
    const health = ui?.state.get('health');
    if (hasLost || typeof health !== 'number') return;
    if (health > 0) {
      wasAlive = true;
      framesWithout = 0;
      return;
    }
    framesWithout += 1;
    if (!wasAlive || framesWithout < FRAMES_WITHOUT_HEALTH) return;
    hasLost = true;
    if (!won) lostScreenShown = openFor?.('showOnNoHealth') ?? false;
  };

  const reported = new Set<string>();
  const reportOnce = (message: string) => {
    if (reported.has(message)) return;
    reported.add(message);
    host.report(message);
  };

  const startRun = (again: boolean) => {
    clearTimeout(timer);
    phase = 'playing';
    paused = false;
    won = false;
    // What the last scene reported after its end. The variables go on to the next level, as `forge.state` does.
    if (again) host.dialogue?.resetRuntime(handedOn !== null);
    const { score: before, state: carriedState } = handedOn ?? { score: 0, state: undefined };
    handedOn = null;
    score = before;
    startedAt = performance.now();
    elapsed = 0;
    lastFrame = startedAt;
    reported.clear();
    refusedLevels.clear();
    host.begin(again, score);

    const scripts = host.scripts();
    const { ui: authored, sceneId } = host.ui();
    const { screens: all, whole } = withinLimits(authored?.screens ?? []);
    if (!whole) reportOnce(`A game can have ${MAX_SCREENS} screens with ${MAX_WIDGETS.toLocaleString('en')} widgets. The others are left out.`);
    const screens = createGameScreens(all, sceneId, changed);
    openFor = (moment) => {
      const chosen = all.filter((screen) => screen[moment] && showsInScene(screen, sceneId));
      for (const { id } of chosen) screens.act('show', id);
      return chosen.length > 0;
    };
    const keys = keysOfScreens(all);
    const values = createGameState(keys, scripts && ((write) => post?.({ type: 'UI_WRITE', ...write })), changed);
    state = values;
    // What every game has without a script, unless a script gives the name another value. The
    // highest health belongs to the health of the engine, not to one that a script counts.
    const provided = (): Record<string, StateValue> => {
      const health = getPlayerHealth();
      return {
        score,
        ...(health ? { health: health.current, ...(values.get('health') === undefined ? { [MAX_HEALTH]: health.max } : {}) } : {}),
      };
    };
    ui = {
      screens,
      state: {
        get: (key) => {
          const own = values.get(key);
          if (own !== undefined) return own;
          const all = provided();
          return Object.hasOwn(all, key) ? all[key] : undefined;
        },
      },
    };
    endHealth = onPlayerHealth(changed);
    endDialogue = host.dialogue?.onChange(redraw) ?? (() => {});
    changed();
    healthTimer = setTimeout(() => {
      if (ui?.state.get('health') === undefined && screens.open().some(({ widgets }) => widgets.some(showsHealth))) reportOnce(NO_HEALTH);
    }, HEALTH_DUE_MS);
    if (!scripts) return;

    /** The number of the last thing that scripts asked of the screens. */
    let seen = 0;
    let sentVersion = 0;
    let sentSeen = 0;
    let sentProvided = '';
    const { output, ...rest } = scripts;
    const started = startScriptRunner({
      ...rest,
      ...(host.dialogue ? { dialogue: scriptDialogue(host.dialogue) } : {}),
      ...(carriedState === undefined ? {} : { state: carriedState }),
      ui: {
        init: () => {
          const given = provided();
          sentProvided = JSON.stringify(given);
          return { keys, screens: describeScreens(all), sceneId, visible: screens.visible(), provided: given };
        },
        beforeTick: screenNews = () => {
          const given = provided();
          const written = JSON.stringify(given);
          if (screens.version() === sentVersion && seen === sentSeen && written === sentProvided) return null;
          sentVersion = screens.version();
          sentSeen = seen;
          sentProvided = written;
          return { type: 'UI_SCREENS', visible: screens.visible(), seen, provided: given };
        },
      },
      output: {
        ...output,
        score: (next) => {
          setScore(next);
          output.score(next);
        },
        uiScreen: ({ action, target, count }) => {
          seen = Math.max(seen, count);
          if (!authored) reportOnce(NO_SCREENS);
          else if (!screens.act(action, target)) reportOnce(`There is no screen "${target.slice(0, 60)}". Check the name in forge.ui.`);
        },
        uiWidget: ({ count, ...change }) => {
          seen = Math.max(seen, count);
          if (!authored) reportOnce(NO_SCREENS);
          else if (!screens.change(change)) reportOnce(`There is no "${change.widget.slice(0, 60)}" in a screen "${change.screen.slice(0, 60)}". Check the names in forge.ui.`);
        },
        uiState: ({ changed: list, seen: takenWrites }) => values.fromWorker(list, takenWrites),
        // Not when the person has paused the game since the script asked.
        restartScene: () => { if (takesInput() && !isLeaving && mayStartAgain()) startAgain(); },
        loadScene,
        win,
        frame: host.frame,
        failed: fail,
      },
    });
    // It can fail while it starts, and the session is then over.
    if (started.isStopped()) return;
    runner = started;
    post = started.post;
  };

  /** The engine has stopped, or was never started again. Let it play. */
  const playAgain = async () => {
    const mine = attempt;
    const mayPlay = await (host.ready?.() ?? true);
    if (mine !== attempt || phase !== 'starting') return;
    if (!mayPlay) return clear();
    wait();
    try {
      const refusal = refusalOf(host.send('play', level ? { level: JSON.stringify(level.scene) } : {}));
      if (refusal === null) return;
      console.error('[GameSession] The engine refused to play again:', refusal);
    } catch (error) {
      console.error('[GameSession] The engine could not play again:', error);
    }
    failToStart();
  };
  /** Scripts that start the game again and again, or two levels that load each other, end it. */
  const mayStartAgain = (): boolean => {
    quickRestarts = performance.now() - startedAt < QUICK_RESTART_MS ? quickRestarts + 1 : 0;
    if (quickRestarts < MAX_QUICK_RESTARTS) return true;
    fail({
      reason: 'restarts',
      notice: 'The game kept starting again. Play mode stopped.',
      log: 'Scripts started the game again and again, each time within a second. Play mode stopped.',
    });
    return false;
  };
  /** Play a scene from its beginning: the one that runs, or `next`. */
  const startAgain = (next: GameLevel | null = level) => {
    const wasPlaying = isPlaying();
    endRun();
    enter(next);
    phase = wasPlaying ? 'stopping' : 'starting';
    host.restarting?.();
    if (!wasPlaying) return void playAgain();
    wait();
    try {
      if (refusalOf(host.send('stop', {})) === null) return;
    } catch (error) {
      console.error('[GameSession] The engine could not stop:', error);
    }
    failToStart();
  };

  /** Why this scene cannot be played. Asked before the game that runs is given up. */
  const refusalOfLevel = (found: FoundLevel): string | null => {
    if (typeof found === 'string') return found;
    if (!found.level) return null;
    try {
      const refusal = refusalOf(host.send('validate_scene', { json: JSON.stringify(found.level.scene) }));
      return refusal === null ? null : `The scene "${found.level.name}" cannot be played: ${refusal}`;
    } catch (error) {
      console.error('[GameSession] The engine could not check a scene:', error);
      return `The scene "${found.level.name}" cannot be played.`;
    }
  };
  /** Returns `false` when the game goes on in the scene that runs, or has ended. */
  const openLevel = (name: string, found: FoundLevel, transition: Partial<SceneTransitionConfig>, state: string): boolean => {
    const refusal = refusalOfLevel(found);
    if (typeof found === 'string' || refusal !== null) {
      if (refusedLevels.size < MAX_REFUSED_LEVELS && refusal !== null) {
        reportOnce(refusal);
        host.levels?.refused(refusal);
      }
      refusedLevels.add(name);
      return false;
    }
    if (!mayStartAgain()) return false;
    const go = () => {
      handedOn = { score, state };
      startAgain(found.level);
    };
    isLeaving = true;
    const mine = attempt;
    void Promise.resolve(host.levels?.cover(name, transition)).then(() => { if (mine === attempt && isPlaying()) go(); });
    return true;
  };
  /** `forge.scene.load`. The score and `forge.state` go on, everything else begins anew. */
  const loadScene = (name: string, transition: Partial<SceneTransitionConfig>, state: string) => {
    if (!takesInput() || isLeaving || refusedLevels.has(name)) return;
    const answer = host.levels?.find(name) ?? NO_LEVELS;
    if (!(answer instanceof Promise)) return void openLevel(name, answer, transition, state);
    // The scene is on its way. The game stands still, so that its score stays that of `state`.
    isLeaving = true;
    const mine = attempt;
    const holds = !paused;
    if (holds) sendPause('pause');
    const isOver = () => mine !== attempt || !isPlaying();
    const goOn = () => {
      isLeaving = false;
      if (holds) sendPause('resume');
    };
    answer.then((found) => {
      if (isOver() || openLevel(name, found, transition, state) || isOver()) return;
      goOn();
    }, (error: unknown) => {
      if (isOver()) return;
      console.error('[GameSession] A scene could not be loaded:', error);
      const message = `The scene "${name.slice(0, 60)}" could not be loaded.`;
      reportOnce(message);
      // Not refused for good: the next try can work.
      host.levels?.refused(message);
      goOn();
    });
  };

  const callFunction = (name: string): boolean => {
    if (!post) {
      reportOnce(`A button calls "${name.slice(0, 60)}", but this game has no scripts.`);
      return false;
    }
    const count = state?.number() ?? null;
    if (count === null) return false;
    // While a menu pauses the game no frame tells the scripts which screens are open.
    const screens = screenNews?.();
    if (screens) post(screens);
    post({ type: 'UI_BUTTON', functionName: name, count });
    return true;
  };
  const restart = () => {
    if (phase === 'stopping' || phase === 'starting') return;
    quickRestarts = 0;
    startAgain(null);
  };
  /** Screens open and close at once, and the scripts hear of it with the next frame. */
  const SCREEN_ACTIONS: Record<string, string> = { show_screen: 'show', hide_screen: 'hide', toggle_screen: 'toggle' };

  return {
    report: reportOnce,
    isRestarting: () => phase === 'stopping' || phase === 'starting',
    isPausedByMenu: () => pausedByMenu,
    showsWin: () => winShown,
    engineMode: (mode) => {
      inEdit = mode === 'edit';
      if (mode === 'play') {
        if (phase === 'playing') {
          paused = false;
          // Not the menu, which would have closed. The next pause is the person's own.
          if (menuPauseSeen) pausedByMenu = menuPauseSeen = false;
          redraw();
        }
        if (phase === 'playing' || phase === 'stopping') return phase === 'stopping';
        const again = phase === 'starting';
        if (!again) quickRestarts = 0;
        try {
          startRun(again);
        } catch (error) {
          console.error('[GameSession] The game could not be started:', error);
          failToStart();
        }
        return again;
      }
      if (mode === 'paused') {
        paused = true;
        menuPauseSeen = pausedByMenu;
        lastFrame = null;
        redraw();
        runner?.pause();
        return phase === 'stopping';
      }
      if (phase === 'stopping') {
        phase = 'starting';
        clearTimeout(timer);
        const mine = attempt;
        setTimeout(() => { if (mine === attempt) void playAgain(); });
      }
      if (phase === 'starting') return true;
      clear();
      return false;
    },
    tick: (frame) => {
      if (!isPlaying()) return;
      followHealth();
      if (runner) return runner.tick(frame);
      // Without scripts nobody else keeps the time. The first frame after a pause has no length.
      const now = performance.now();
      elapsed += lastFrame === null ? 0 : now - lastFrame;
      lastFrame = now;
      host.frame(frame, elapsed);
    },
    collision: (event) => runner?.collision(event),
    gameEvent: (event) => {
      if (!isPlaying()) return;
      if (event.eventName === 'collectible_collected' && event.sourceEntityId !== null) setScore(score + host.valueOfCollectible(event.sourceEntityId));
      // Everyone hears of it once, whether a script or the engine won first.
      if (event.eventName === 'game_win' && !win()) return;
      runner?.gameEvent(event);
    },
    restart,
    stop: () => {
      const restarting = phase === 'stopping' || phase === 'starting';
      clear();
      if (restarting && inEdit) host.leave();
    },
    ui: () => ui,
    conversation: () => (takesInput() && host.dialogue?.get().runtime.isActive ? host.dialogue : null),
    onChange: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    write: (key, value) => takesInput() && (state?.write(key, value) ?? false),
    press: (action) => {
      if (!takesInput() || !isRecord(action)) return false;
      const { type } = action;
      if (typeof type === 'string' && Object.hasOwn(SCREEN_ACTIONS, type)) {
        const done = typeof action.screenId === 'string' && (ui?.screens.act(SCREEN_ACTIONS[type], action.screenId) ?? false);
        if (!done) reportOnce('A button opens or closes a screen that is not there any more. Choose its screen again.');
        return done;
      }
      if (type === 'scene_reset') {
        restart();
        return true;
      }
      if (type === 'call_function' && typeof action.functionName === 'string') return callFunction(action.functionName);
      if (type === 'set_state' && typeof action.key === 'string') return state?.write(action.key, action.value) ?? false;
      return false;
    },
  };
}

