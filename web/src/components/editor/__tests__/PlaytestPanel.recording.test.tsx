/** @vitest-environment jsdom */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { PlaytestPanel } from '../PlaytestPanel';
import { publishPlayTick, resetPlayTickBus } from '@/lib/playtest/playTickBus';
import { MAX_TRACE_TICKS } from '@/lib/playtest/inputTrace';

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

  it('says that a recording has ended by itself, and only then', () => {
    render(<PlaytestPanel />);
    expect(screen.getByText(new RegExp(`ends by itself after ${MAX_TRACE_TICKS} ticks`))).toBeInTheDocument();
    const ticks = (count: number) => act(() => {
      for (let tick = 1; tick <= count; tick++) {
        publishPlayTick({ entities: {}, inputState: { pressed: {}, axes: {} }, elapsedMs: tick * 16 });
      }
    });

    fireEvent.click(screen.getByRole('button', { name: 'Record input' }));
    ticks(5);
    fireEvent.click(screen.getByRole('button', { name: 'Stop recording input' }));
    expect(screen.queryByText(/because it was full/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Record input' }));
    ticks(MAX_TRACE_TICKS);
    expect(screen.getByText(`Recording ended after ${MAX_TRACE_TICKS} ticks (1.8 seconds), because it was full. What you did after that is not in it.`)).toHaveAttribute('role', 'status');

    fireEvent.click(screen.getByRole('button', { name: 'Record input' }));
    expect(screen.queryByText(/because it was full/)).toBeNull();
  });

  it('leaves recording mode when Play stops and permits a fresh recording', () => {
    const view = render(<PlaytestPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Record input' }));
    state.engineMode = 'edit';
    view.rerender(<PlaytestPanel />);
    expect(screen.getByRole('button', { name: 'Record input' })).toBeDisabled();
    state.engineMode = 'play';
    view.rerender(<PlaytestPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Record input' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop recording input' }));
    expect(screen.getByRole('button', { name: 'Replay recorded input' })).toBeEnabled();
  });
});
