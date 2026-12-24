import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { revealChat } from '@/lib/chat/revealChat';
import { useChatStore } from '@/stores/chatStore';
import { useEditorStore } from '@/stores/editorStore';
import { useOnboardingStore } from '@/stores/onboardingStore';
import { FirstChanges } from '../FirstChanges';

vi.mock('@/lib/chat/revealChat', () => ({ revealChat: vi.fn() }));

type State = Partial<ReturnType<typeof useEditorStore.getState>>;
const set = (state: State) => act(() => { useEditorStore.setState(state); });
const playAndStop = () => {
  set({ engineMode: 'play' });
  set({ engineMode: 'paused' });
  set({ engineMode: 'play' });
  expect(suggestions()).toEqual([]);
  set({ engineMode: 'edit' });
};
const suggestions = () => screen.queryAllByRole('button').map((button) => button.textContent).filter(Boolean);
const node = (name: string) => ({ entityId: name, name, parentId: null, children: [], components: [], visible: true });
const THREE = ['Change a color', 'Add an enemy', 'Change the player'];

describe('FirstChanges (#10173)', () => {
  const sendMessage = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    useEditorStore.setState({ engineMode: 'edit', orchestratorStatus: 'executing', sceneGraph: { nodes: { a: node('Ground') }, rootIds: ['a'] } });
    useOnboardingStore.setState({ firstChangesShown: false });
    useChatStore.setState({ composerDraft: '', sendMessage });
    render(<StrictMode><FirstChanges /></StrictMode>);
    set({ orchestratorStatus: 'completed' });
  });
  afterEach(cleanup);

  it('suggests three changes after the first time that a built game was played', () => {
    expect(suggestions()).toEqual([]);
    playAndStop();
    expect(suggestions()).toEqual(THREE);
    expect(useOnboardingStore.getState().firstChangesShown).toBe(true);
  });

  it('offers to move a platform only in a game that has one', () => {
    set({ sceneGraph: { nodes: { a: node('Floating Platform 2') }, rootIds: ['a'] } });
    playAndStop();
    expect(suggestions()).toEqual(['Change a color', 'Add an enemy', 'Move a platform']);
  });

  it('begins the sentence in the chat, and sends nothing', () => {
    playAndStop();
    fireEvent.click(screen.getByRole('button', { name: 'Add an enemy' }));
    expect(useChatStore.getState().composerDraft).toBe('Add an enemy that ');
    expect(revealChat).toHaveBeenCalledTimes(1);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(suggestions()).toEqual([]);
  });

  it('does so once', () => {
    playAndStop();
    fireEvent.click(screen.getByRole('button', { name: 'Close suggestions' }));
    expect(suggestions()).toEqual([]);
    playAndStop();
    expect(suggestions()).toEqual([]);
    expect(localStorage.getItem('forge-onboarding-v2')).toContain('"firstChangesShown":true');
  });

  it('says nothing in a project that was opened after another one had been built', () => {
    cleanup();
    render(<FirstChanges />);
    playAndStop();
    expect(suggestions()).toEqual([]);
  });

  it.each(['idle', 'failed', 'cancelled', 'awaiting_approval'] as const)('says nothing when the build is %s', (orchestratorStatus) => {
    set({ orchestratorStatus });
    playAndStop();
    expect(suggestions()).toEqual([]);
    expect(useOnboardingStore.getState().firstChangesShown).toBe(false);
  });
});
