/**
 * @vitest-environment jsdom
 *
 * With the real store and the real profile generator: whatever a creator does in
 * the Accessibility panel, the key bindings of the project stay as they are.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@/test/utils/componentTestUtils';
import { useEditorStore, setCommandDispatcher } from '@/stores/editorStore';
import type { InputBinding } from '@/stores/slices/types';
import { AccessibilityPanel } from '../AccessibilityPanel';

const BINDINGS: InputBinding[] = [
  { actionName: 'jump', actionType: 'digital', sources: ['Space', 'KeyW'], player: 0 },
  { actionName: 'move_horizontal', actionType: 'axis', sources: [], positiveKeys: ['KeyD'], negativeKeys: ['KeyA'], player: 0 },
  { actionName: 'attack', actionType: 'digital', sources: ['Enter'], player: 1 },
];

const dispatch = vi.fn();
const bindingCommands = () => dispatch.mock.calls.filter(([command]) => String(command).endsWith('_input_binding'));

describe('AccessibilityPanel and the key bindings of the project', () => {
  beforeEach(() => {
    dispatch.mockClear();
    setCommandDispatcher(dispatch);
    useEditorStore.setState({ inputBindings: BINDINGS, accessibilityProfile: null });
  });

  afterEach(() => cleanup());

  it('Auto-Generate lists the bindings and leaves them alone', async () => {
    render(<AccessibilityPanel />);
    fireEvent.click(screen.getByLabelText('Auto-generate accessibility profile'));

    expect(await screen.findByText('jump')).toBeInTheDocument();
    expect(bindingCommands()).toEqual([]);
  });

  it('switching Input Remapping on and off, and closing the panel, leaves them alone', async () => {
    const { unmount } = render(<AccessibilityPanel />);
    fireEvent.click(screen.getByLabelText('Auto-generate accessibility profile'));
    await screen.findByText('jump');

    fireEvent.click(screen.getByLabelText('Enable input remapping'));
    fireEvent.click(screen.getByLabelText('Disable input remapping'));
    fireEvent.click(screen.getByLabelText('Enable input remapping'));
    unmount();

    expect(bindingCommands()).toEqual([]);
  });

  it('keeps a binding that the creator makes while the panel is open', async () => {
    const { unmount } = render(<AccessibilityPanel />);
    fireEvent.click(screen.getByLabelText('Auto-generate accessibility profile'));
    await screen.findByText('jump');
    // The profile still names both actions, and the project has neither any more.
    useEditorStore.setState({ inputBindings: [] });
    fireEvent.click(screen.getByLabelText('Enable input remapping'));
    expect(bindingCommands()).toContainEqual(['set_input_binding', expect.objectContaining({ actionName: 'jump' })]);

    useEditorStore.getState().setInputBinding({ actionName: 'jump', actionType: 'digital', sources: ['KeyJ'], player: 0 });
    unmount();

    const removed = dispatch.mock.calls.filter(([command]) => command === 'remove_input_binding').map(([, { actionName }]) => actionName);
    expect(removed).toContain('attack');
    expect(removed).not.toContain('jump');
  });
});
