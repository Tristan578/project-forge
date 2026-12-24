// @vitest-environment jsdom
/** A menu that pauses the game and starts it again, through the editor's real events and stores (#10649). */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { handleTransformEvent } from '@/hooks/events/transformEvents';
import { createGameSession, type GameSession } from '@/lib/gameSession/gameSession';
import { setRunningSession } from '@/lib/gameSession/runningSession';
import { useEditorStore } from '@/stores/editorStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { createEditorSessionHost } from '../editorScriptHost';

const mode = () => useEditorStore.getState().engineMode;
const report = (next: string) => handleTransformEvent('ENGINE_MODE_CHANGED', { mode: next }, useEditorStore.setState, useEditorStore.getState);
const engine = { handle_command: vi.fn((_command: string, _payload: unknown) => ({ success: true })) };
const commands = () => engine.handle_command.mock.calls.map(([command]) => command);
let session: GameSession;

beforeEach(() => {
  vi.useFakeTimers();
  const ui = useUIBuilderStore.getState();
  ui.loadScreens(null);
  ui.createScreen('Pause', 'pause_menu');
  useEditorStore.setState({ engineMode: 'edit', allScripts: {} });
  session = createGameSession(createEditorSessionHost(engine as never, vi.fn(), vi.fn()));
  setRunningSession(session);
});
afterEach(() => {
  session.stop();
  setRunningSession(null);
  vi.useRealTimers();
});

it('shows Play again after a restart from a menu that paused the game', async () => {
  report('play');
  session.engineMode('play');
  session.press({ type: 'show_screen', screenId: useUIBuilderStore.getState().screens[0].id });
  await vi.advanceTimersByTimeAsync(1);
  report('paused');
  session.engineMode('paused');
  expect(mode()).toBe('paused');

  session.press({ type: 'scene_reset' });
  report('edit');
  // Edit is only on the way. The editor must not take it for a Stop.
  expect(mode()).toBe('paused');
  await vi.advanceTimersByTimeAsync(1);
  report('play');
  expect(mode()).toBe('play');
  expect(session.isRestarting()).toBe(false);
  expect(commands().filter((command) => ['pause', 'stop', 'play', 'resume'].includes(command))).toEqual(['pause', 'stop', 'play']);
});
