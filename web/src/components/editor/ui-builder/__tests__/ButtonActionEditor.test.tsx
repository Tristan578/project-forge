// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import type { ButtonAction } from '@/stores/uiBuilderTypes';
import { WidgetPropertyPanel } from '../WidgetPropertyPanel';

const ui = () => useUIBuilderStore.getState();
let menu: string;
let shop: string;
const action = () => (ui().screens[0].widgets[0].config as { action: ButtonAction }).action;
const choose = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  ui().loadScreens(null);
  menu = ui().createScreen('Menu');
  shop = ui().createScreen('Shop');
  ui().setActiveScreen(menu);
  ui().addWidget(menu, 'button');
  render(<WidgetPropertyPanel />);
});
afterEach(cleanup);

it('lets the author say which screen, value or function a button is for', () => {
  choose('When pressed', 'show_screen');
  expect(action()).toEqual({ type: 'show_screen', screenId: shop });
  choose('Screen', menu);
  expect(action()).toEqual({ type: 'show_screen', screenId: menu });
  choose('When pressed', 'hide_screen');
  expect(action()).toEqual({ type: 'hide_screen', screenId: menu });

  choose('When pressed', 'set_state');
  choose('Name of the value', 'level');
  for (const [typed, value] of [['3', 3], ['true', true], ['hard', 'hard'], ['', '']] as const) {
    choose('New value', typed);
    expect(action()).toEqual({ type: 'set_state', key: 'level', value });
  }

  choose('When pressed', 'call_function');
  fireEvent.change(screen.getByLabelText(/Name of the function/), { target: { value: 'buy' } });
  expect(action()).toEqual({ type: 'call_function', functionName: 'buy' });
  choose('When pressed', 'scene_reset');
  expect(action()).toEqual({ type: 'scene_reset' });
});

it('shows that a screen is gone', () => {
  choose('When pressed', 'show_screen');
  ui().deleteScreen(shop);
  cleanup();
  render(<WidgetPropertyPanel />);
  expect((screen.getByLabelText('Screen') as HTMLSelectElement).selectedOptions[0].textContent).toBe('Choose a screen');
});
