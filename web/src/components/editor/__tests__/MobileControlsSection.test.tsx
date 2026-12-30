/** The creator's choices for the controls on a phone, with the real store (#10632). */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DEFAULT_TOUCH_CONFIG } from '@/lib/play/touchLayout';
import { useEditorStore } from '@/stores/editorStore';
import { MobileControlsSection } from '../MobileControlsSection';

const config = () => useEditorStore.getState().mobileTouchConfig;
const digital = (actionName: string, player?: number) => ({ actionName, actionType: 'digital' as const, sources: ['KeyE'], player });

beforeEach(() => {
  useEditorStore.setState({ mobileTouchConfig: DEFAULT_TOUCH_CONFIG, inputBindings: [digital('jump'), digital('fire'), digital('second', 1)], sceneModified: false });
  render(<MobileControlsSection />);
});

afterEach(cleanup);

it('changes the look, and marks the scene as changed', () => {
  fireEvent.change(screen.getByRole('combobox', { name: 'Stick' }), { target: { value: 'right' } });
  fireEvent.change(screen.getByRole('slider', { name: 'Button size' }), { target: { value: '80' } });
  fireEvent.change(screen.getByRole('slider', { name: 'Opacity' }), { target: { value: '0.5' } });
  expect(config()).toEqual({ ...DEFAULT_TOUCH_CONFIG, stick: 'right', size: 80, opacity: 0.5 });
  expect(useEditorStore.getState().sceneModified).toBe(true);
});

it('lets the creator choose the actions that have a button, in their order, and go back', () => {
  expect(screen.queryByRole('checkbox', { name: 'jump' })).toBeNull();
  fireEvent.change(screen.getByRole('combobox', { name: 'Buttons' }), { target: { value: 'own' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'jump' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'fire' }));
  expect(config().buttons).toEqual(['jump', 'fire']);
  // The second player has no phone of their own.
  expect(screen.queryByRole('checkbox', { name: /second/ })).toBeNull();
  fireEvent.click(screen.getByRole('checkbox', { name: 'jump' }));
  expect(config().buttons).toEqual(['fire']);
  fireEvent.change(screen.getByRole('combobox', { name: 'Buttons' }), { target: { value: 'auto' } });
  expect(config().buttons).toBeNull();
});

it('turns the controls off, and hides what follows from them', () => {
  fireEvent.click(screen.getByRole('checkbox', { name: 'Enabled' }));
  expect(config().enabled).toBe(false);
  expect(screen.queryByRole('combobox')).toBeNull();
});
