/** @vitest-environment jsdom */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { PlaytestPanel } from '../PlaytestPanel';
import { publishPlayTick, resetPlayTickBus } from '@/lib/playtest/playTickBus';
import { MAX_TRACE_DURATION_MS, MAX_TRACE_TICKS } from '@/lib/playtest/inputTrace';

const state = vi.hoisted(() => ({
  engineMode: 'play',
  primaryId: 'player',
  sceneName: 'Fixture',
  inputBindings: [],
  allGameComponents: {},
  sceneGraph: { nodes: {}, rootIds: [] },
}));

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: Object.assign(
    (selector: (value: typeof state) => unknown) => selector(state),
    { getState: () => state },
  ),
  getCommandDispatcher: () => null,
}));

describe('runtime recording controls', () => {
  beforeEach(() => {
    state.engineMode = 'play';
    resetPlayTickBus();
  });
  afterEach(cleanup);

  it('makes an automatically completed recording available for replay', () => {
    render(<PlaytestPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Record input' }));
    act(() => {
      for (let tick = 1; tick <= MAX_TRACE_TICKS; tick++) {
        publishPlayTick({ entities: {}, inputState: { pressed: {}, axes: {} }, elapsedMs: tick * 16 });
      }
    });
    expect(screen.getByRole('button', { name: 'Record input' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Replay recorded input' })).toBeEnabled();
  });

  it('explains both limits before recording starts', () => {
    render(<PlaytestPanel />);
    expect(screen.getByText(/120 ticks.*30 seconds.*whichever comes first/)).toBeInTheDocument();
  });

  it('identifies the tick limit, not manual stop, and clears it for the next recording', () => {
    render(<PlaytestPanel />);
    const status = /Recording ended/;
    let elapsed = 0;
    const ticks = (count: number) => act(() => {
      for (let tick = 1; tick <= count; tick++) {
        elapsed += 16;
        publishPlayTick({ entities: {}, inputState: { pressed: {}, axes: {} }, elapsedMs: elapsed });
      }
    });

    fireEvent.click(screen.getByRole('button', { name: 'Record input' }));
    ticks(5);
    fireEvent.click(screen.getByRole('button', { name: 'Stop recording input' }));
    expect(screen.queryByText(status)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Record input' }));
    ticks(MAX_TRACE_TICKS);
    ticks(2);
    expect(screen.getByText('Recording ended at the 120-tick limit. Recorded 120 ticks (1.920 seconds). Input after the recorded portion is not included.')).toHaveAttribute('role', 'status');

    fireEvent.click(screen.getByRole('button', { name: 'Record input' }));
    expect(screen.queryByText(status)).toBeNull();
  });

  it('identifies the elapsed limit and reports only the preceding captured input', () => {
    render(<PlaytestPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Record input' }));
    act(() => {
      publishPlayTick({ entities: {}, inputState: { pressed: {}, axes: {} }, elapsedMs: 15000 });
      publishPlayTick({ entities: {}, inputState: { pressed: {}, axes: {} }, elapsedMs: 28000 });
      publishPlayTick({ entities: {}, inputState: { pressed: {}, axes: {} }, elapsedMs: MAX_TRACE_DURATION_MS + 1 });
      publishPlayTick({ entities: {}, inputState: { pressed: {}, axes: {} }, elapsedMs: MAX_TRACE_DURATION_MS + 2 });
    });
    expect(screen.getByText('Recording ended at the 30-second elapsed limit. Recorded 2 ticks (28.000 seconds). Input after the recorded portion is not included.')).toHaveAttribute('role', 'status');
    expect(screen.getByRole('button', { name: 'Record input' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Replay recorded input' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Record input' }));
    expect(screen.queryByText(/Recording ended/)).toBeNull();
  });

  it.each(['edit', 'paused'])('cancels active recording when Play changes to %s, permits a fresh recording', (mode) => {
    const view = render(<PlaytestPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Record input' }));
    state.engineMode = mode;
    view.rerender(<PlaytestPanel />);
    expect(screen.getByRole('button', { name: 'Record input' })).toBeDisabled();
    act(() => {
      publishPlayTick({ entities: {}, inputState: { pressed: {}, axes: {} }, elapsedMs: MAX_TRACE_DURATION_MS + 1 });
    });
    expect(screen.queryByText(/Recording ended/)).toBeNull();
    state.engineMode = 'play';
    view.rerender(<PlaytestPanel />);
    expect(screen.getByRole('button', { name: 'Replay recorded input' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Record input' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop recording input' }));
    expect(screen.getByRole('button', { name: 'Replay recorded input' })).toBeEnabled();
    expect(screen.queryByText(/Recording ended/)).toBeNull();
  });
});
