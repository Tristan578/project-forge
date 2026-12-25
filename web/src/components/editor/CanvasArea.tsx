'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useViewport } from '@/hooks/useViewport';
import { useEngineEvents } from '@/hooks/useEngineEvents';
import { useScriptRunner } from '@/lib/scripting/useScriptRunner';
import { usePointerLock } from '@/hooks/usePointerLock';
import { getWasmModule } from '@/hooks/useEngine';
import { useEditorStore } from '@/stores/editorStore';
import { useChatStore } from '@/stores/chatStore';
import { getCanvasKeyMap, eventToKeyCombo } from '@/lib/workspace/keybindings';
import { InitOverlay } from './InitOverlay';
import { startGameSounds, stopGameSounds } from '@/lib/audio/gameSounds';
import { startFollowingPlayer, stopFollowingPlayer } from '@/lib/gameParts/followCamera';
import { notePlayStarted, notePlayStopped } from '@/lib/gameParts/startAgain';
import { SimpleScore } from './SimpleScore';
import { StartHint } from './StartHint';
import { OnboardingChecklist } from './OnboardingChecklist';
import { PerformanceProfiler } from './PerformanceProfiler';
import { NoWayToWinNote } from './NoWayToWinNote';
import { RenderErrorNotice } from './RenderErrorNotice';
import { ViewPresetButtons } from './ViewPresetButtons';
import { UICanvasOverlay } from './ui-builder/UICanvasOverlay';
import { UIRuntimeRenderer } from './ui-builder/UIRuntimeRenderer';
import { EDITOR_CANVAS_ID } from '@/lib/engine/canvasId';

// Shared with engine recovery and the replay runner: see `lib/engine/canvasId`.
const CANVAS_ID = EDITOR_CANVAS_ID;

// Keyboard orbit step sizes — kept small enough that held-key repeat feels
// smooth, large enough that a single tap is perceptible.
const ORBIT_YAW_STEP = 0.1;    // radians (~5.7°)
const ORBIT_PITCH_STEP = 0.08; // radians (~4.6°)
const ZOOM_STEP = 0.5;         // radius units

/** Map keybinding action names to WASM engine commands. */
const ACTION_COMMANDS: Record<string, (wasm: ReturnType<typeof getWasmModule>) => void> = {
  translate: (w) => w?.handle_command('set_gizmo_mode', { mode: 'translate' }),
  rotate: (w) => w?.handle_command('set_gizmo_mode', { mode: 'rotate' }),
  scale: (w) => w?.handle_command('set_gizmo_mode', { mode: 'scale' }),
  delete: (w) => w?.handle_command('delete_entities', { entityIds: Array.from(useEditorStore.getState().selectedIds) }),
  duplicate: (w) => { const id = useEditorStore.getState().primaryId; if (id) w?.handle_command('duplicate_entity', { entityId: id }); },
  undo: (w) => w?.handle_command('undo', {}),
  redo: (w) => w?.handle_command('redo', {}),
  focus: (w) => { const id = useEditorStore.getState().primaryId; if (id) w?.handle_command('focus_camera', { entityId: id }); },
  deselect: (w) => w?.handle_command('clear_selection', {}),
  'orbit-left': (w) => w?.handle_command('orbit_camera', { deltaYaw: -ORBIT_YAW_STEP }),
  'orbit-right': (w) => w?.handle_command('orbit_camera', { deltaYaw: ORBIT_YAW_STEP }),
  // Arrow Up/Down match mouse-drag convention: dragging up (negative screen-Y)
  // tilts the view upward, which corresponds to a NEGATIVE pitch delta in
  // bevy_panorbit_camera (positive pitch raises the camera above the target so
  // the view tilts down to track it). Keeping arrows and mouse drag consistent
  // avoids the "inverted controls" surprise flagged in #8338 review.
  'orbit-up': (w) => w?.handle_command('orbit_camera', { deltaPitch: -ORBIT_PITCH_STEP }),
  'orbit-down': (w) => w?.handle_command('orbit_camera', { deltaPitch: ORBIT_PITCH_STEP }),
  'zoom-in': (w) => w?.handle_command('orbit_camera', { deltaRadius: -ZOOM_STEP }),
  'zoom-out': (w) => w?.handle_command('orbit_camera', { deltaRadius: ZOOM_STEP }),
};

const isTextField = (element: Element | null) =>
  element instanceof HTMLElement
  && (element.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName));

export function CanvasArea() {
  const { dimensions, isReady } = useViewport(CANVAS_ID);
  const hudElements = useEditorStore((s) => s.hudElements);
  const engineMode = useEditorStore((s) => s.engineMode);
  const gameWon = useEditorStore((s) => s.gameWon);
  const noWayToWin = useEditorStore((s) => s.noWayToWin);
  const startingAgain = useEditorStore((s) => s.startingAgain);
  // Starting again stops the game for a moment, which must not show the editor's boxes.
  const isEditing = engineMode === 'edit' && !startingAgain;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rightPanelTab = useChatStore((s) => s.rightPanelTab);

  // Connect engine events to Zustand store
  useEngineEvents({ wasmModule: getWasmModule() });

  // Drive user entity scripts in Play mode. The hook self-gates on
  // engineMode==='play' (no worker is spawned in Edit mode), so mounting it
  // unconditionally here is safe — and it is the ONLY place that registers the
  // per-frame play-tick callback. Without this mount, pressing Play renders the
  // scene but runs none of the user's scripts (#8751).
  useScriptRunner({ wasmModule: getWasmModule() });

  // Pointer lock for FirstPerson camera mouse look
  usePointerLock(CANVAS_ID);

  // The engine hears keys only while the canvas has the focus, and Play is pressed on a
  // button, so without this the keys did nothing until the view was clicked (#10668).
  // Someone who is typing, such as to the assistant that started the game, keeps the focus.
  useEffect(() => {
    if (engineMode === 'play' && !isTextField(document.activeElement)) {
      canvasRef.current?.focus({ preventScroll: true });
    }
  }, [engineMode]);

  // Also after a stop that the engine reports, such as Esc.
  useEffect(() => {
    if (engineMode === 'play') {
      startFollowingPlayer();
      startGameSounds();
      notePlayStarted();
    } else if (engineMode === 'edit') {
      stopFollowingPlayer();
      stopGameSounds();
      notePlayStopped();
    }
  }, [engineMode]);

  // Build key→action map from customizable registry (re-reads on each render
  // so localStorage changes take effect immediately)
  const keyMap = getCanvasKeyMap();

  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLCanvasElement>) => {
    // Play/Paused mode: Bevy handles keyboard natively, except Escape to exit
    if (engineMode === 'play' || engineMode === 'paused') {
      if (e.key === 'Escape') {
        // Not for a key that is held since it closed a dialogue.
        if (!e.repeat) getWasmModule()?.handle_command('stop', {});
        e.preventDefault();
      }
      return;
    }

    // Skip when focus is in an input/textarea (shouldn't happen on canvas, but guard)
    const tag = (e.target as HTMLElement).tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    const combo = eventToKeyCombo(e.nativeEvent);
    if (!combo) return;

    const action = keyMap.get(combo);
    if (!action) return;

    const handler = ACTION_COMMANDS[action];
    if (handler) {
      handler(getWasmModule());
      e.preventDefault();
    }
  }, [engineMode, keyMap]);

  return (
    <div className="relative h-full w-full overflow-hidden bg-zinc-900">
      <canvas
        ref={canvasRef}
        id={CANVAS_ID}
        data-editor-region="canvas"
        tabIndex={isReady ? 0 : -1}
        role="application"
        aria-label="3D viewport — use keyboard shortcuts to navigate"
        onKeyDown={handleKeyDown}
        className={`block h-full w-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-purple-500/50${isReady ? '' : ' invisible'}`}
      />

      {/* Game HUD overlay - visible during play mode */}
      {engineMode !== 'edit' && hudElements.length > 0 && (
        <div className="pointer-events-none absolute inset-0">
          {hudElements.map((el) => (
            el.visible && (
              <div
                key={el.id}
                className="absolute"
                style={{
                  left: `${el.x}%`,
                  top: `${el.y}%`,
                  fontSize: `${el.fontSize && el.fontSize > 0 ? el.fontSize : 24}px`,
                  // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank stored text color is unset; falls back to the default swatch
                  color: el.color || 'white',
                  textShadow: '1px 1px 2px rgba(0,0,0,0.8)',
                  fontFamily: 'monospace',
                  fontWeight: 'bold',
                }}
              >
                {el.text}
              </div>
            )
          ))}
        </div>
      )}

      {/* Win overlay — the visible "you won" surface for the core journey.
          Driven by the gameWon store flag, which is flipped by the engine
          GAME_EVENT ('game_win') handler or forge.game.win() from a script.
          Reset to false on every play()/stop() so a replay starts clean. */}
      {engineMode !== 'edit' && gameWon && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute inset-0 flex items-center justify-center"
        >
          <div className="rounded-2xl bg-zinc-900/85 px-10 py-6 text-center shadow-2xl ring-1 ring-purple-500/40">
            <p className="text-4xl font-extrabold tracking-wide text-purple-300">
              You Win!
            </p>
            <p className="mt-1 text-sm text-zinc-400">Press Esc to return to the editor</p>
          </div>
        </div>
      )}

      {engineMode !== 'edit' && <SimpleScore />}

      {startingAgain && (
        <div role="status" className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <p className="rounded-2xl bg-[var(--sf-bg-surface)]/90 px-8 py-5 text-3xl font-bold text-[var(--sf-text)] shadow-2xl">
            Caught! You start again.
          </p>
        </div>
      )}

      {engineMode !== 'edit' && noWayToWin && (
        <NoWayToWinNote onDismiss={() => canvasRef.current?.focus({ preventScroll: true })} />
      )}

      {/* UI Builder Canvas Overlay - visible in edit mode when UI tab active */}
      {engineMode === 'edit' && rightPanelTab === 'ui' && <UICanvasOverlay />}

      {/* UI Runtime Renderer - visible in play/paused mode */}
      {engineMode !== 'edit' && <UIRuntimeRenderer />}

      {/* Inside the view, so that they never cover a control of the panels (#10667) */}
      {isEditing && <OnboardingChecklist />}
      {isEditing && isReady && <StartHint />}
      <PerformanceProfiler />

      {/* Initialization overlay with progress and error handling */}
      <InitOverlay />

      {/* GPU render errors (#8887): skipped, or the viewport stopped drawing */}
      <RenderErrorNotice />

      {/* Camera preset buttons */}
      {isReady && (
        <div className="absolute top-2 right-2">
          <ViewPresetButtons />
        </div>
      )}

      {/* Dimension indicator (only show when ready) */}
      {isReady && (
        <div className="absolute bottom-2 right-2 rounded bg-zinc-900/80 px-2 py-1 text-xs text-zinc-400">
          {dimensions.width} × {dimensions.height}
        </div>
      )}
    </div>
  );
}
