/**
 * Which keys a running dialogue keeps from the game behind it, with the real stores.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DialogueOverlay } from '../DialogueOverlay';
import { useDialogueStore, type DialogueTree } from '@/stores/dialogueStore';
import { useEditorStore } from '@/stores/editorStore';

const TREE = {
  id: 'talk', name: 'Talk', startNodeId: 'a', variables: {},
  nodes: [
    { id: 'a', type: 'text', speaker: 'Guard', text: 'Halt!', next: 'b' },
    { id: 'b', type: 'text', speaker: 'Guard', text: 'Go on.', next: 'c' },
    { id: 'c', type: 'choice', text: 'Well?', choices: [{ id: 'yes', text: 'Yes', nextNodeId: 'a' }, { id: 'no', text: 'No', nextNodeId: null }] },
  ],
} as unknown as DialogueTree;

const onCanvas = vi.fn();
const onRelease = vi.fn();
const runtime = () => useDialogueStore.getState().runtime;
const canvas = () => screen.getByTestId('canvas');
const start = () => act(() => useDialogueStore.getState().startDialogue('talk'));

beforeEach(() => {
  vi.clearAllMocks();
  useDialogueStore.getState().loadTrees({ talk: TREE });
  useEditorStore.setState({ engineMode: 'play' });
  render(<><canvas data-testid="canvas" tabIndex={0} onKeyDown={onCanvas} onKeyUp={onRelease} /><textarea aria-label="Chat" /><DialogueOverlay /></>);
  // The engine listens on the element itself.
  canvas().addEventListener('keydown', onCanvas);
});
afterEach(() => {
  cleanup();
  useDialogueStore.getState().resetRuntime();
  useEditorStore.setState({ engineMode: 'edit' });
});

describe('keys while a dialogue is open', () => {
  it('Escape closes the dialogue and does not reach the canvas, which would stop Play', () => {
    start();
    fireEvent.keyDown(canvas(), { key: 'Escape' });
    expect(runtime().isActive).toBe(false);
    expect(onCanvas).not.toHaveBeenCalled();
    // With nothing open, the next one is for the canvas.
    fireEvent.keyDown(canvas(), { key: 'Escape' });
    expect(onCanvas).toHaveBeenCalled();
  });

  it('a second Escape reaches the game, also when a script starts the dialogue again', () => {
    vi.useFakeTimers();
    try {
      start();
      fireEvent.keyDown(canvas(), { key: 'Escape' });
      start();
      // Still held: neither closes this one nor stops the game.
      fireEvent.keyDown(canvas(), { key: 'Escape', repeat: true });
      expect(onCanvas).not.toHaveBeenCalled();
      expect(runtime().isActive).toBe(true);
      fireEvent.keyDown(canvas(), { key: 'Escape' });
      expect(onCanvas).toHaveBeenCalled();
      onCanvas.mockClear();
      vi.advanceTimersByTime(1000);
      fireEvent.keyDown(canvas(), { key: 'Escape' });
      expect(onCanvas).not.toHaveBeenCalled();
      expect(runtime().isActive).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives the focus back to the game when it closes, but not to anything else', () => {
    canvas().focus();
    start();
    screen.getByRole('button', { name: /Close/ }).focus();
    act(() => useDialogueStore.getState().endDialogue());
    expect(document.activeElement).toBe(canvas());
    start();
    screen.getByLabelText('Chat').focus();
    act(() => useDialogueStore.getState().endDialogue());
    expect(document.activeElement).toBe(screen.getByLabelText('Chat'));
  });

  it('a click on History leaves the focus where it is, so that Space still goes on', () => {
    start();
    // `fireEvent` returns false when the default, which moves the focus, was prevented.
    expect(fireEvent.mouseDown(screen.getByRole('button', { name: /History/ }))).toBe(false);
  });

  it('Space goes on with the text and does not make the character jump', () => {
    start();
    fireEvent.keyDown(canvas(), { key: ' ' });
    expect(runtime().currentNodeId).toBe('b');
    expect(onCanvas).not.toHaveBeenCalled();
    // The game still hears that a key is let go, or it would stay down.
    fireEvent.keyUp(canvas(), { key: ' ' });
    expect(onRelease).toHaveBeenCalledTimes(1);
  });

  it('a Space that is still held from a jump does not skip the text', () => {
    start();
    fireEvent.keyDown(canvas(), { key: ' ', repeat: true });
    expect(runtime().currentNodeId).toBe('a');
    expect(onCanvas).not.toHaveBeenCalled();
  });

  it('other keys still reach the game', () => {
    start();
    fireEvent.keyDown(canvas(), { key: 'w' });
    expect(onCanvas).toHaveBeenCalled();
  });

  it('number keys choose, and are not for the game', () => {
    start();
    fireEvent.keyDown(canvas(), { key: ' ' });
    fireEvent.keyDown(canvas(), { key: ' ' });
    fireEvent.keyDown(canvas(), { key: '2' });
    expect(runtime().isActive).toBe(false);
    expect(onCanvas).not.toHaveBeenCalled();
  });

  it('leaves typing alone', () => {
    start();
    const field = screen.getByLabelText('Chat');
    // `fireEvent` returns false when the key was taken away from the field.
    expect(fireEvent.keyDown(field, { key: ' ' })).toBe(true);
    fireEvent.keyDown(field, { key: 'h' });
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(runtime()).toMatchObject({ isActive: true, currentNodeId: 'a' });
  });

  it('lets Enter press a choice that has the focus', () => {
    start();
    fireEvent.keyDown(canvas(), { key: ' ' });
    fireEvent.keyDown(canvas(), { key: ' ' });
    expect(fireEvent.keyDown(screen.getByRole('button', { name: /Yes/ }), { key: 'Enter' })).toBe(true);
  });

  it('does nothing while the game is paused, when the dialogue is hidden', () => {
    start();
    act(() => useEditorStore.setState({ engineMode: 'paused' }));
    fireEvent.keyDown(canvas(), { key: 'Escape' });
    fireEvent.keyDown(canvas(), { key: ' ' });
    expect(runtime()).toMatchObject({ isActive: true, currentNodeId: 'a' });
    expect(onCanvas).toHaveBeenCalled();
  });
});
