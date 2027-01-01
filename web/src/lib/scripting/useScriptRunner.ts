import { useEffect, useRef, useCallback } from 'react';
import { useEditorStore, setPlayTickCallback } from '@/stores/editorStore';
import { setDialogueReporter, useDialogueStore } from '@/stores/dialogueStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { showError } from '@/lib/toast';
import { resetPlayTickBus } from '@/lib/playtest/playTickBus';
import { getScriptIsolationMode, resolveScriptTransport } from '@/lib/scripting/sandboxConfig';
import { loadSandboxWorkerSource } from '@/lib/scripting/sandboxOrigin';
import { createEditorScriptHost } from './editorScriptHost';
import { loadScriptWorker } from './scriptWorkerLoader';
import {
  resetScriptRegistries, startScriptRunner,
  type PlayFrame, type ScriptCollisionEvent, type ScriptGameEvent, type ScriptRunner, type ScriptRunnerHost,
} from './scriptRunner';

export { SANDBOX_RUNTIME_ERROR_CONSOLE_LIMIT } from './editorScriptHost';
export { WATCHDOG_TIMEOUT_MS, type ScriptGameEvent } from './scriptRunner';

// Module-level collision callback (replaces window.__scriptCollisionCallback)
let _scriptCollisionCallback: ((event: ScriptCollisionEvent) => void) | null = null;

export function getScriptCollisionCallback() {
  return _scriptCollisionCallback;
}

// Module-level game-event callback, mirroring the collision-callback bridge. Set
// while in Play mode; consumed by the engine GAME_EVENT handler in gameEvents.ts.
let _scriptGameEventCallback: ((event: ScriptGameEvent) => void) | null = null;

export function getScriptGameEventCallback() {
  return _scriptGameEventCallback;
}

interface ScriptRunnerOptions {
  wasmModule: ScriptRunnerHost['engine'] | null;
}

/** Runs the scene's scripts while the editor plays it. The work is in `scriptRunner.ts`. */
export function useScriptRunner({ wasmModule }: ScriptRunnerOptions) {
  const engineMode = useEditorStore((s) => s.engineMode);
  const addScriptLog = useEditorStore((s) => s.addScriptLog);
  const runnerRef = useRef<ScriptRunner | null>(null);

  /** End the session's scripts, if there is one, and what the editor keeps for them. */
  const endPlaySession = useCallback(() => {
    // Nulled first, so that the next Play never finds a runner that has stopped.
    const runner = runnerRef.current;
    runnerRef.current = null;
    setPlayTickCallback(null);
    runner?.stop();
    resetPlayTickBus();
    useEditorStore.getState().setHudElements([]);
    useUIBuilderStore.getState().resetRuntimeScreens();
    useDialogueStore.getState().resetRuntime();
  }, []);

  // A dialogue that had to be stopped says why in the script console.
  useEffect(() => {
    setDialogueReporter((message) => addScriptLog({ entityId: '*', level: 'error', message, timestamp: Date.now() }));
    return () => setDialogueReporter(null);
  }, [addScriptLog]);

  // A scene that is opened during Play ends the game, whoever opens it (#10642). The engine
  // applies the scene first and then the Stop, so the new scene is what Stop leaves. The old
  // scripts end here, not at the engine's answer: until then they could reach the new scene.
  useEffect(() => useEditorStore.subscribe((state, before) => {
    if (state.openedSceneCount === before.openedSceneCount || state.engineMode === 'edit') return;
    endPlaySession();
    state.stop();
  }), [endPlaySession]);

  // Fetch the code of the worker now, not at Play: ~150 KB must not be what the
  // first Play waits for. A failure here is retried (and reported) when Play
  // actually starts.
  useEffect(() => {
    const sandboxed = resolveScriptTransport(getScriptIsolationMode()).transport === 'sandboxed-origin';
    (sandboxed ? loadSandboxWorkerSource() : loadScriptWorker())?.catch(() => undefined);
  }, []);

  useEffect(() => {
    if (engineMode === 'play' && !runnerRef.current && wasmModule) {
      // A message from the last session can arrive after it was reset at Stop.
      useUIBuilderStore.getState().resetRuntimeScreens();
      const runner = startScriptRunner(createEditorScriptHost(wasmModule, addScriptLog, ({ notice, log }) => {
        // Here, not left to the edit-mode branch below: an effect that runs in play
        // mode before it would find a runner and start nothing.
        endPlaySession();
        addScriptLog({ entityId: '*', level: 'error', message: log, timestamp: Date.now() });
        showError(notice);
        // The engine must stop too: a save while it still plays stores the
        // scene from before Play. Its answer sets the mode.
        useEditorStore.getState().stop();
      }));
      if (!runner.isStopped()) {
        runnerRef.current = runner;
        setPlayTickCallback((data: unknown) => runner.tick(data as PlayFrame));
      }
    }

    if (engineMode === 'paused') runnerRef.current?.pause();

    if (engineMode === 'edit' && runnerRef.current) endPlaySession();
  }, [engineMode, wasmModule, addScriptLog, endPlaySession]);

  // Export the callbacks via module-level variables (not window globals).
  // They stay through a pause: the engine's last step before one is reported after it.
  useEffect(() => {
    const runner = engineMode === 'edit' ? null : runnerRef.current;
    _scriptCollisionCallback = runner?.collision ?? null;
    _scriptGameEventCallback = runner?.gameEvent ?? null;
  }, [engineMode]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (runnerRef.current) {
        setPlayTickCallback(null);
        runnerRef.current.stop();
        runnerRef.current = null;
      }
      useDialogueStore.getState().resetRuntime();
      resetScriptRegistries();
      resetPlayTickBus();
    };
  }, []);
}
