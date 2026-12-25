/**
 * Runs a game in a file that its creator exported (#10756). The page around it is made by
 * `lib/export`, loads the engine, and calls `SpawnForgeGame.play`. The rest is the same code
 * as in a published game.
 *
 * `scripts/exported-player-loader.cjs` bundles this file with the script worker inside, as text
 * for the editor. It asks no server for anything, so that a file also plays from a disk.
 */
import { EXPORTED_SCENE_LOAD_TIMEOUT_MS } from '@/lib/config/timeouts';
import type { PlayEngineRuntime } from '@/lib/engine/loadPlayEngine';
import { startPublishedGame } from '@/lib/play/startPublishedGame';
import type { PlayFrame } from '@/lib/scripting/scriptRunner';
import { createPlayedGame } from '../playedGame';
import { createScreen, LOADING, STARTED } from '../screen';
import page from '../index.html';
import styles from '../player.css';
import { loadWorkerFromText } from './textWorker';

/** What the page's own touch controls hold down (`lib/export/touchControls.ts`). */
interface TouchInput {
  pressed: Record<string, boolean>;
  justPressed: Record<string, boolean>;
  justReleased: Record<string, boolean>;
  axes: Record<string, number>;
}

export interface ExportedGame {
  /** What the engine draws on. */
  canvas: HTMLCanvasElement;
  /** The exported scene, as an object. */
  scene: unknown;
  /** All scenes of the game, that one first. */
  scenes: readonly { id: string; name: string }[];
  /** Get the scene at this place of `scenes`. */
  loadLevel: (index: number) => Promise<unknown>;
  projectType?: '2d' | '3d';
  reduceQuality?: boolean;
  /** Instantiates the engine that came with the file. */
  loadEngine: () => Promise<PlayEngineRuntime>;
  /** The engine has taken the scene. */
  onSceneAccepted?: () => void;
  /** Every event of the engine, for measurements. */
  onEvent?: (type: string, payload: unknown) => void;
  /** Each frame of the browser while the game is there. */
  onFrame?: (now: number) => void;
}

/** The parts of the published player's page that lie over the game. */
const PARTS = ['ui', 'hud', 'won', 'cover', 'notice', 'busy', 'stopped', 'status'];

/** Put the canvas in a box of the same size, with everything that is drawn over it. */
function addScreen(canvas: HTMLCanvasElement): void {
  const style = document.createElement('style');
  style.textContent = `${styles}\n#spawnforge-game { position: relative; overflow: hidden; width: fit-content; }`;
  // First, so that the page's own rules win.
  document.head.prepend(style);
  const box = document.createElement('div');
  box.id = 'spawnforge-game';
  canvas.replaceWith(box);
  const parts = new DOMParser().parseFromString(page, 'text/html');
  box.append(canvas, ...PARTS.map((id) => document.importNode(parts.getElementById(id)!, true)));
}

/** The engine knows nothing of the touch controls of the page. */
function withTouch(frame: PlayFrame): PlayFrame {
  const page = window as unknown as { __forgeTouchInput?: TouchInput; __forgeTouchFlush?: () => void };
  const touch = page.__forgeTouchInput;
  if (!touch) return frame;
  const input = (frame.inputState ?? {}) as Partial<TouchInput>;
  const held = (own: Record<string, boolean> | undefined, added: Record<string, boolean>) =>
    ({ ...own, ...Object.fromEntries(Object.entries(added).filter(([, isOn]) => isOn)) });
  const inputState = {
    ...input,
    pressed: held(input.pressed, touch.pressed),
    justPressed: held(input.justPressed, touch.justPressed),
    justReleased: held(input.justReleased, touch.justReleased),
    axes: { ...input.axes, ...Object.fromEntries(Object.entries(touch.axes).filter(([, value]) => value !== 0)) },
  };
  page.__forgeTouchFlush?.();
  return { ...frame, inputState };
}

/**
 * Play the game. Called once, after a click, because a browser gives a page no sound before.
 * @throws When the game cannot start. The message is for the player to read.
 */
export async function play({ canvas, scene, scenes, loadLevel, projectType, reduceQuality = false, loadEngine, onSceneAccepted, onEvent, onFrame }: ExportedGame): Promise<void> {
  addScreen(canvas);
  canvas.tabIndex = 0;
  let engine: PlayEngineRuntime | null = null;
  const screen = createScreen(() => {
    played.restart();
    canvas.focus();
  });
  screen.say(LOADING);
  const played = createPlayedGame(scene, canvas, () => engine, screen, () => {}, {
    place: 'an exported game',
    loadWorker: loadWorkerFromText,
    levels: { list: scenes, load: async (id) => ({ scene: await loadLevel(scenes.findIndex((each) => each.id === id)) }) },
    frame: withTouch,
  });
  let mayPlay = true;
  try {
    engine = await startPublishedGame({
      canvasId: canvas.id,
      scene,
      projectType,
      reduceQuality,
      sceneTimeoutMs: EXPORTED_SCENE_LOAD_TIMEOUT_MS,
      signal: new AbortController().signal,
      loadEngine,
      onEvent: (type, payload) => {
        onEvent?.(type, payload);
        played.onEvent(type, payload);
      },
      onRenderError: (payload) => console.error('[Game] The engine could not draw something:', payload),
      onCommandError: (command) => console.warn('[Game] The engine could not do this:', command),
      onRefused: (_command, error) => console.warn('[Game]', error),
      onStage: (stage) => { if (stage === 'start') onSceneAccepted?.(); },
      beforePlay: async () => (mayPlay = await played.ready()),
    });
  } catch (error) {
    played.stop();
    throw error;
  }
  if (onFrame) {
    const next = () => {
      onFrame(performance.now());
      requestAnimationFrame(next);
    };
    requestAnimationFrame(next);
  }
  if (!mayPlay) return;
  screen.say(STARTED);
}
