import { useEffect, useRef, useCallback } from 'react';
import { useEditorStore, setPlayTickCallback } from '@/stores/editorStore';
import { setDialogueLanguage, setDialogueReporter, useDialogueStore } from '@/stores/dialogueStore';
import { createGameSession, type GameSession } from '@/lib/gameSession/gameSession';
import { setRunningSession } from '@/lib/gameSession/runningSession';
import { resetPlayTickBus } from '@/lib/playtest/playTickBus';
import { getScriptIsolationMode, resolveScriptTransport } from '@/lib/scripting/sandboxConfig';
import { loadSandboxWorkerSource } from '@/lib/scripting/sandboxOrigin';
import { createEditorSessionHost, previewedBundle, resetEditorSession } from './editorScriptHost';
import {
  resetScriptRegistries,
  type PlayFrame, type ScriptCollisionEvent, type ScriptGameEvent, type ScriptRunnerHost,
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

/**
 * Runs the game while the editor plays it: its screens, and its scripts when it has any.
 * The work is in `gameSession.ts`. A restart stays inside the session (`transformEvents.ts`).
 */
export function useScriptRunner({ wasmModule }: ScriptRunnerOptions) {
  const engineMode = useEditorStore((s) => s.engineMode);
  const addScriptLog = useEditorStore((s) => s.addScriptLog);
  const sessionRef = useRef<GameSession | null>(null);

  /** End the game, if there is one, and what the editor keeps for it. */
  const endPlaySession = useCallback(() => {
    // Nulled first, so that the next Play never finds a game that has ended.
    const session = sessionRef.current;
    sessionRef.current = null;
    setPlayTickCallback(null);
    setRunningSession(null);
    session?.stop();
    resetEditorSession();
  }, []);

  // A dialogue that had to be stopped says why in the script console.
  useEffect(() => {
    setDialogueReporter((message) => addScriptLog({ entityId: '*', level: 'error', message, timestamp: Date.now() }));
    return () => setDialogueReporter(null);
  }, [addScriptLog]);

  // Conversations are in the language that the author has chosen, as the screens are (`editorScriptHost.ts`).
  const language = useEditorStore(previewedBundle);
  useEffect(() => {
    setDialogueLanguage(language);
    return () => setDialogueLanguage(null);
  }, [language]);

  // Sandboxed transport only: fetch the bundled worker text now, not at Play.
  // The 5 s watchdog starts on the first tick, and a cold chunk load of ~150 KB
  // must not be what spends it. A failure here is retried (and reported) when
  // Play actually starts.
  useEffect(() => {
    if (resolveScriptTransport(getScriptIsolationMode()).transport !== 'sandboxed-origin') return;
    loadSandboxWorkerSource().catch(() => undefined);
  }, []);

  useEffect(() => {
    if (engineMode === 'play' && !sessionRef.current && wasmModule) {
      const session = createGameSession(createEditorSessionHost(wasmModule, addScriptLog, endPlaySession));
      sessionRef.current = session;
      setPlayTickCallback((data: unknown) => session.tick(data as PlayFrame));
      setRunningSession(session);
    }
    if (engineMode === 'edit') {
      if (sessionRef.current) endPlaySession();
      return;
    }
    sessionRef.current?.engineMode(engineMode);
  }, [engineMode, wasmModule, addScriptLog, endPlaySession]);

  // Export the callbacks via module-level variables (not window globals).
  // They stay through a pause: the engine's last step before one is reported after it.
  useEffect(() => {
    const session = engineMode === 'edit' ? null : sessionRef.current;
    _scriptCollisionCallback = session?.collision ?? null;
    _scriptGameEventCallback = session?.gameEvent ?? null;
  }, [engineMode]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (sessionRef.current) {
        setPlayTickCallback(null);
        setRunningSession(null);
        sessionRef.current.stop();
        sessionRef.current = null;
      }
      useDialogueStore.getState().resetRuntime();
      resetScriptRegistries();
      resetPlayTickBus();
    };
  }, []);
}
