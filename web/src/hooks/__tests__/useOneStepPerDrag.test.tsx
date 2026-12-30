/**
 * @vitest-environment jsdom
 */

import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { useOneStepPerDrag } from '../useOneStepPerDrag';

const dispatch = vi.fn((_command: string, _payload: unknown) => ({ success: true }));
/** What the engine is told, in order: `held`, `free`, or the value of the slider. */
const told = () => dispatch.mock.calls.map(([command, payload]) => {
  const { held, brightness } = payload as { held?: boolean; brightness?: number };
  if (command === 'hold_scene_settings') return held ? 'held' : 'free';
  return brightness;
});

function Panel() {
  const panel = useRef<HTMLDivElement>(null);
  useOneStepPerDrag(panel);
  const update = useEditorStore((s) => s.updateAmbientLight);
  return (
    <div ref={panel}>
      <input type="range" aria-label="Brightness" min={0} max={100} defaultValue={0}
        onChange={(e) => update({ brightness: Number(e.target.value) })} />
      <input type="checkbox" aria-label="Switch" />
    </div>
  );
}

const slider = () => screen.getByLabelText('Brightness');

beforeEach(() => {
  dispatch.mockClear();
  setCommandDispatcher(dispatch as never);
});
afterEach(() => {
  cleanup();
  setCommandDispatcher(null as never);
});

describe('useOneStepPerDrag', () => {
  it('holds the step back from the first value until the slider is let go', () => {
    render(<Panel />);
    fireEvent.input(slider(), { target: { value: '10' } });
    fireEvent.input(slider(), { target: { value: '20' } });
    expect(told()).toEqual(['held', 10, 20]);
    fireEvent.pointerUp(document.body);
    slider().dispatchEvent(new Event('change', { bubbles: true }));
    expect(told()).toEqual(['held', 10, 20, 'free']);
    fireEvent.input(slider(), { target: { value: '30' } });
    slider().dispatchEvent(new Event('change', { bubbles: true }));
    expect(told()).toEqual(['held', 10, 20, 'free', 'held', 30, 'free']);
  });

  it('takes an arrow key that is held down for one drag', () => {
    render(<Panel />);
    for (const value of ['1', '2', '3']) {
      fireEvent.keyDown(slider(), { key: 'ArrowRight' });
      fireEvent.input(slider(), { target: { value } });
      slider().dispatchEvent(new Event('change', { bubbles: true }));
    }
    fireEvent.keyUp(slider(), { key: 'ArrowRight' });
    expect(told()).toEqual(['held', 1, 2, 3, 'free']);
  });

  it('leaves a checkbox alone', () => {
    render(<Panel />);
    fireEvent.click(screen.getByLabelText('Switch'));
    fireEvent.pointerUp(document.body);
    expect(told()).toEqual([]);
  });

  it('lets go when the panel closes', () => {
    const { unmount } = render(<Panel />);
    fireEvent.input(slider(), { target: { value: '10' } });
    unmount();
    expect(told()).toEqual(['held', 10, 'free']);
  });
});
