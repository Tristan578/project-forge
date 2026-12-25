/** Designing a screen, with the real store, panel and view (#10672). */
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
});
