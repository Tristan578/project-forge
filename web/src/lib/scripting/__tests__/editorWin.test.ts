/**
 * A win in the editor's Play mode, with the real store, hook and engine event handler.
 *
 * @vitest-environment jsdom
 */
import { afterAll, afterEach, beforeEach, describe, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { handleGameEvent } from '@/hooks/events/gameEvents';
import { setGameDispatcher } from '@/stores/slices/gameSlice';
import { useEditorStore } from '@/stores/editorStore';
import { useScriptRunner } from '../useScriptRunner';
import { winsOncePerGame } from './winOnceContract';

vi.mock('@/lib/scripting/scriptWorkerLoader', () => ({
  newScriptWorker: () => new Worker(new URL('http://localhost/worker.js')),
  // Loaded. `scriptWorkerLoader.test.ts` and `scriptRunner.test.ts` cover the wait.
  loadScriptWorker: () => null,
}));

/** The worker of the current game; what it was sent is all this test needs. */
class FakeWorker {
  static current: FakeWorker;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  posted: Array<{ type: string; eventName?: string }> = [];
  constructor() {
    FakeWorker.current = this;
  }
  postMessage(message: { type: string; eventName?: string }) {
    this.posted.push(message);
  }
  terminate() {}
}

const before = useEditorStore.getState();

describe('forge.game.onWin in the editor', () => {
  beforeEach(() => {
    vi.stubGlobal('Worker', FakeWorker);
    setGameDispatcher(vi.fn());
  });
  afterEach(() => {
    cleanup();
    useEditorStore.setState(before, true);
  });
  afterAll(() => vi.unstubAllGlobals());

  winsOncePerGame(() => {
    // The engine answers `play` and `stop` with the new mode.
    const play = () => act(() => {
      useEditorStore.getState().play();
      useEditorStore.setState({ engineMode: 'play' });
    });
    const stop = () => act(() => {
      useEditorStore.getState().stop();
      useEditorStore.setState({ engineMode: 'edit' });
    });
    useEditorStore.setState((state) => ({
      engineMode: 'edit',
      sceneGraph: { ...state.sceneGraph, completionMode: 'sandbox' },
      allScripts: { e1: { source: 'forge.game.onWin(function () {});', enabled: true } },
    }));
    renderHook(() => useScriptRunner({ wasmModule: { handle_command: () => ({ success: true }) } }));
    play();
    return {
      engineWins: () => {
        const event = { eventName: 'game_win', sourceEntityId: 'goal', targetEntityId: 'player' };
        act(() => { handleGameEvent('GAME_EVENT', event, vi.fn() as never, vi.fn() as never); });
      },
      scriptWins: () => act(() => {
        FakeWorker.current.onmessage?.(new MessageEvent('message', { data: { type: 'game_win' } }));
      }),
      playAgain: () => {
        stop();
        play();
      },
      timesHeard: () => FakeWorker.current.posted.filter(({ eventName }) => eventName === 'game_win').length,
    };
  });
});
