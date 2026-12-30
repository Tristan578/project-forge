/** Designing a screen, with the real store, panel and view (#10672). */
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EDITOR_CANVAS_ID } from '@/lib/engine/canvasId';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { UIBuilderPanel } from '../../UIBuilderPanel';
import { UICanvasOverlay } from '../UICanvasOverlay';

const ui = () => useUIBuilderStore.getState();
const next = () => act(() => { vi.advanceTimersByTime(20); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('CSS', { supports: () => true });
  ui().loadScreens(null);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the UI Builder', () => {
  it('has its screen shown while one can see it, and not from behind another tab', () => {
    const { rerender, unmount } = render(<UIBuilderPanel isShown />);
    expect(ui().isPanelShown).toBe(true);
    rerender(<UIBuilderPanel isShown={false} />);
    expect(ui().isPanelShown).toBe(false);
    rerender(<UIBuilderPanel isShown />);
    unmount();
    expect(ui().isPanelShown).toBe(false);
  });

  it('leads back to the settings of the screen from a widget, and shows them for another screen', () => {
    ui().addWidget(ui().createScreen('One'), 'text');
    render(<UIBuilderPanel />);
    const settings = () => screen.queryByLabelText('Show on start');
    expect(settings()).toBeNull();
    fireEvent.click(screen.getByText('Back to the settings of the screen'));
    expect(settings()).not.toBeNull();
    act(() => ui().selectWidget(ui().screens[0].widgets[0].id));
    fireEvent.click(screen.getByRole('button', { name: 'Screen settings' }));
    expect(settings()).not.toBeNull();
    act(() => ui().selectWidget(ui().screens[0].widgets[0].id));
    act(() => { ui().createScreen('Two'); });
    expect(settings()).not.toBeNull();
  });
});

describe('the view', () => {
  it('shows the screen with the names of its values, follows each change, and selects a widget', () => {
    ui().createScreen('HUD', 'hud');
    render(<UICanvasOverlay />);
    next();
    const design = screen.getByTestId('ui-design');
    expect(design.textContent).toContain('Score: {{score}}');
    const [text, bar] = ui().screens[0].widgets;
    act(() => ui().updateWidget(ui().screens[0].id, text.id, { config: { content: 'Points: {{score}}' } } as never));
    next();
    expect(design.textContent).toContain('Points: {{score}}');
    fireEvent.click(screen.getByRole('progressbar'));
    expect(ui().selectedWidgetId).toBe(bar.id);
    next();
    expect(screen.getByRole('progressbar').style.outline).toContain('2px');
  });

  it('works nothing, whatever a button would do in the game', () => {
    ui().createScreen('Main', 'main_menu');
    render(<UICanvasOverlay />);
    next();
    const play = ui().screens[0].widgets.find(({ name }) => name === 'play_button')!;
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    next();
    expect(screen.getByRole('button', { name: 'Play' })).toBeDefined();
    expect(ui().selectedWidgetId).toBe(play.id);
    expect(document.activeElement).toBe(document.body);
  });
  /** The view is 1000 by 500 pixels, and the page shows it at half its size. */
  const showHalved = () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ width: 500, height: 250 } as DOMRect);
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(500);
    render(<><canvas id={EDITOR_CANVAS_ID} data-testid="canvas" /><UICanvasOverlay /></>);
    next();
  };
  const point = (type: string, element: Element, clientX: number, clientY: number) => fireEvent(element, Object.assign(new MouseEvent(type, { bubbles: true, clientX, clientY }), { pointerId: 1 }));

  it('moves a widget to where it is dragged, as one step of Undo, and stays inside the screen', () => {
    ui().createScreen('Main', 'main_menu');
    const play = () => ui().screens[0].widgets.find(({ name }) => name === 'play_button')!;
    const { x, y, width } = play();
    showHalved();
    const button = () => screen.getByRole('button', { name: 'Play' });
    const steps = ui().undoStack.length;
    point('pointerdown', button(), 100, 100);
    point('pointermove', button(), 102, 101);
    expect(button().style.translate).toBe('');
    point('pointermove', button(), 150, 75);
    expect(button().style.translate).toBe('100px -50px');
    expect(play()).toMatchObject({ x, y });
    point('pointerup', button(), 150, 75);
    expect(play()).toMatchObject({ x: x + 10, y: y - 10 });
    expect(ui().undoStack.length).toBe(steps + 1);
    act(() => ui().uiUndo());
    expect(play()).toMatchObject({ x, y });
    next();
    point('pointerdown', button(), 100, 100);
    point('pointermove', button(), -900, 100);
    point('pointerup', button(), -900, 100);
    // Its place is that of its middle.
    expect(play()).toMatchObject({ x: width / 2, y });
  });

  it.each([
    ['top_left', {}, [70, 80], [0, 0]],
    ['bottom_right', {}, [100, 100], [30, 20]],
    ['center', {}, [85, 90], [15, 10]],
    ['top_left', { width: 120 }, [0, 80], [-20, 0]],
    ['top_left', { constraints: { offsetX: 50, minHeight: 200 } }, [65, 60], [-5, 0]],
  ] as const)('keeps the whole of a widget on the screen (%s, %j)', (anchor, more, farRight, farLeft) => {
    const id = ui().createScreen('HUD');
    const text = ui().addWidget(id, 'text');
    ui().updateWidget(id, text, { x: 40, y: 40, width: 30, height: 20, anchor, ...more } as never);
    showHalved();
    const at = () => { const { x, y } = ui().screens[0].widgets[0]; return [x, y]; };
    const drag = (by: number) => {
      point('pointerdown', screen.getByText('Text'), 0, 0);
      point('pointermove', screen.getByText('Text'), by, by);
      point('pointerup', screen.getByText('Text'), by, by);
      next();
    };
    drag(900);
    expect(at()).toEqual(farRight);
    drag(-900);
    expect(at()).toEqual(farLeft);
  });

  it('moves nothing with a press, or with a drag that is broken off', () => {
    ui().createScreen('Main', 'main_menu');
    showHalved();
    const before = ui().screens;
    const button = screen.getByRole('button', { name: 'Play' });
    point('pointerdown', button, 100, 100);
    point('pointerup', button, 100, 100);
    point('pointerdown', button, 100, 100);
    point('pointermove', button, 200, 100);
    point('pointercancel', button, 200, 100);
    point('pointermove', button, 300, 100);
    expect(button.style.translate).toBe('');
    expect(ui().screens).toBe(before);
  });

  it('takes a widget in a list for itself, and a click beside the widgets for the screen', () => {
    const id = ui().createScreen('List');
    const list = ui().addWidget(id, 'scroll_view');
    const text = ui().addWidget(id, 'text');
    ui().reparentWidget(id, text, list);
    showHalved();
    const shown = screen.getByText('Text');
    fireEvent.click(shown);
    expect(ui().selectedWidgetId).toBe(text);
    const at = () => ui().screens[0].widgets.map(({ x }) => x);
    const [before] = at();
    point('pointerdown', shown, 100, 100);
    point('pointermove', shown, 150, 100);
    point('pointerup', shown, 150, 100);
    expect(at()[0]).toBe(before);
    expect(at()[1]).not.toBe(before);
    expect(ui().selectedWidgetId).toBe(text);
    fireEvent.click(screen.getByTestId('canvas'));
    expect(ui().selectedWidgetId).toBeNull();
  });
});
