/**
 * Start a published game on a canvas: load the engine, give it the scene, press Play.
 *
 * Used by the `/play` page itself, and by the player's frame when the player has an
 * origin of its own. Keep it free of React, stores and monitoring: the frame has none.
 */
import { PLAY_ENGINE_SETTLE_MS } from '@/lib/config/timeouts';
import { loadPlayEngine, type PlayEngineLoadOptions, type PlayEngineRuntime } from '@/lib/engine/loadPlayEngine';
import { loadSceneWhenReady, refusalOf, settleDelay } from '@/lib/engine/playSceneLoad';
import { RENDER_ERROR_EVENT } from '@/lib/engine/renderErrorWire';
import type { OptionalCommand, PlayerFailure } from '@/lib/play/playerMessages';
import { readProjectTypeFromSceneData } from '@/lib/scenes/sceneProjectType';

export interface StartPublishedGameOptions {
  canvasId: string;
  /** The published scene, as an object. */
  scene: unknown;
  /** For a scene that does not say it, because it is older than the setting. */
  projectType?: '2d' | '3d' | undefined;
  /** How long the engine may take to accept the scene. */
  sceneTimeoutMs?: number;
  /** Lower the quality on a phone. Yes by default. */
  reduceQuality?: boolean;
  /** Ends every wait. The game does not start after it. */
  signal: AbortSignal;
  /** Where to get the engine. */
  engine?: Pick<PlayEngineLoadOptions, 'cdnRoot' | 'onOriginSkipped' | 'onOriginUsed' | 'onProgress' | 'onState'>;
  /** Brings the engine itself, in place of `engine`. */
  loadEngine?: () => Promise<PlayEngineRuntime>;
  /** From here the engine owns the canvas, and a second start on the same page is not safe. */
  onCanvasTaken?: () => void;
  /** Every other event of the engine. It takes no command while it reports one. */
  onEvent?: (type: string, payload: unknown) => void;
  /** The payload of the engine's `RENDER_ERROR`. */
  onRenderError: (payload: unknown) => void;
  /** The engine skipped a command for an object that was deleted. It says so once for each kind. */
  onCommandError: (command: string) => void;
  /** The engine refused a command that the game can do without. */
  onRefused: (command: OptionalCommand, error: Error) => void;
  /** Asked before Play. After `false` the engine is returned with the scene in it, and does not play. */
  beforePlay?: () => Promise<boolean>;
  /** What is being done from here on, and so what failed if this throws. The engine comes first. */
  onStage?: (stage: PlayerFailure) => void;
}

/**
 * @returns The running engine, or `null` when `signal` ended the start.
 * @throws When the game cannot start. The message is for the player to read.
 * @throws {SceneLoadCancelled} When `signal` ends the start during the scene load.
 */
export async function startPublishedGame({
  canvasId, scene, projectType, sceneTimeoutMs, reduceQuality = true, signal, engine, loadEngine = () => loadPlayEngine(engine), onCanvasTaken, onEvent, onRenderError, onCommandError, onRefused, beforePlay, onStage,
}: StartPublishedGameOptions): Promise<PlayEngineRuntime | null> {
  // No deadline for all of it: the engine is large, and a slow line needs minutes (#10712).
  // Each step inside ends by itself when nothing happens any more.
  const runtime = await loadEngine();
  if (signal.aborted) return null;

  // Engine events: input state for scripts, and render errors (#8887).
  runtime.set_event_callback((eventPayload: unknown) => {
    let payload;
    try {
      payload = typeof eventPayload === 'string' ? JSON.parse(eventPayload) : eventPayload;
    } catch {
      // ignore parse errors
      return;
    }
    try {
      if (payload?.type === 'INPUT_STATE_CHANGED') {
        (window as unknown as Record<string, unknown>).__forgeInputState = payload.data ?? payload;
      } else if (payload?.type === RENDER_ERROR_EVENT) {
        onRenderError(payload.payload);
      } else if (payload?.type === 'COMMAND_ERROR') {
        const command: unknown = payload.payload?.command;
        onCommandError(typeof command === 'string' ? command : 'unreadable');
      } else if (typeof payload?.type === 'string') {
        onEvent?.(payload.type, payload.payload);
      }
    } catch (error) {
      // The engine is in the middle of a frame and cannot do anything with it.
      console.error('[SpawnForge Play] An event of the engine could not be handled:', error);
    }
  });

  // Past this point Bevy owns the canvas, so a retry is no longer safe.
  onCanvasTaken?.();
  runtime.init_engine(canvasId);

  onStage?.('scene');
  // Load scene data. The payload is an OBJECT carrying the scene JSON —
  // the engine deserialises whatever JS value it is handed, so a JSON
  // string has no `json` field and is refused — and the engine only
  // accepts commands once its first frame has run, so this waits for that
  // within a bound (#10196).
  await loadSceneWhenReady((command, payload) => runtime.handle_command(command, payload), scene, { signal, ...(sceneTimeoutMs !== undefined && { timeoutMs: sceneTimeoutMs }) });
  if (signal.aborted) return null;
  onStage?.('start');

  // A 2D game's sprites render only through the engine's 2D camera, which
  // exists only in 2D mode — and `/play` never asked for it, so every
  // published 2D game loaded in the default 3D mode, reached "ready", and
  // showed nothing (#10227). The scene file carries the type now and the
  // engine queues it on `load_scene`; it is ALSO sent here, after the scene
  // is accepted and before `play`, so the step is observable without an
  // engine and a refusal is a failed start, like `play`'s, rather than a
  // blank canvas. A 3D or legacy scene (no key) needs nothing: 3D is the
  // engine's default.
  if ((readProjectTypeFromSceneData(scene) ?? projectType) === '2d') {
    const refusal = refusalOf(runtime.handle_command('set_project_type', { projectType: '2d' }));
    if (refusal !== null) throw new Error(`The game could not start: 2D mode was refused: ${refusal}`);
  }

  // Auto-reduce quality on mobile
  const isMobile = reduceQuality && (
    /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    'ontouchstart' in window ||
    navigator.maxTouchPoints > 0);
  if (isMobile) {
    // A refused command used to be silent here (#10196). The game is still
    // playable, so this is reported and is not an error screen.
    const refusal = refusalOf(runtime.handle_command('set_quality', { preset: 'low' }));
    if (refusal !== null) onRefused('set_quality', new Error(`Engine refused set_quality: ${refusal}`));
  }

  // Start play mode after a short delay for the engine to settle. An
  // unmount aborts the delay so this function finishes instead of hanging.
  await settleDelay(PLAY_ENGINE_SETTLE_MS, signal);
  if (signal.aborted) return null;
  if (beforePlay) {
    const mayPlay = await beforePlay();
    if (signal.aborted) return null;
    if (!mayPlay) return runtime;
  }

  // `play` is the game starting, not a tune-up like `set_quality`: the
  // engine can refuse it (no camera, mode queue not ready), and a refusal
  // used to be logged while the overlay came down over a canvas that was
  // never going to play. It is a failed start, reported like one.
  const playRefusal = refusalOf(runtime.handle_command('play', {}));
  if (playRefusal !== null) throw new Error(`The game could not start: ${playRefusal}`);
  return runtime;
}
