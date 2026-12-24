/**
 * The controls of the Scripts panel with a keyboard and a screen reader (#10582).
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { cleanup, render, screen } from '@/test/utils/componentTestUtils';
import { useEditorStore } from '@/stores/editorStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { loadScripts, saveScript } from '@/stores/scriptLibraryStore';
import { ScriptExplorerPanel } from '../ScriptExplorerPanel';

const before = useEditorStore.getState();
const openScriptEditor = vi.fn();

const node = (entityId: string, name: string) => ({ entityId, name, parentId: null, children: [], components: [], visible: true });

beforeEach(() => {
  localStorage.clear();
  openScriptEditor.mockClear();
  useWorkspaceStore.setState({ openScriptEditor });
  useEditorStore.setState({
    primaryId: null,
    sceneGraph: { nodes: { a: node('a', 'Door'), b: node('b', 'Enemy'), c: node('c', 'Player') }, rootIds: ['a', 'b', 'c'] },
    allScripts: {
      a: { source: 'x', enabled: true },
      b: { source: 'y', enabled: false },
      c: { source: 'z', enabled: true },
    },
  });
});
afterEach(() => {
  cleanup();
  useEditorStore.setState(before, true);
});

const row = (name: string) => screen.getByRole('group', { name });
const button = (name: RegExp) => screen.getByRole('button', { name });

describe('Scripts panel with a keyboard', () => {
  it('names the object, the state and the purpose of each control', () => {
    render(<ScriptExplorerPanel />);
    expect(button(/^Enemy, script off, open/)).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Script of Enemy' })).not.toBeChecked();
    expect(screen.getByRole('switch', { name: 'Script of Player' })).toBeChecked();
    expect(button(/^Remove the script of Enemy$/)).toBeInTheDocument();
    // A control inside a control cannot be reached.
    expect(document.querySelectorAll('button button, button [role="switch"]')).toHaveLength(0);
  });

  it('opens, switches and deletes with Tab, Enter and Space', async () => {
    const user = userEvent.setup();
    render(<ScriptExplorerPanel />);
    button(/^Enemy, script off/).focus();
    await user.keyboard('{Enter}');
    expect(openScriptEditor).toHaveBeenCalledWith('b', 'Enemy');

    await user.tab();
    await user.keyboard(' ');
    expect(useEditorStore.getState().allScripts.b?.enabled).toBe(true);
    expect(screen.getByRole('switch', { name: 'Script of Enemy' })).toHaveFocus();
    expect(openScriptEditor).toHaveBeenCalledTimes(1);

    await user.tab();
    await user.keyboard('{Enter}');
    expect(useEditorStore.getState().allScripts.b).toBeUndefined();
    expect(row('Script of Player')).toHaveFocus();
    // Still held: the key must not do anything to the next script.
    await user.keyboard('{Enter}');
    expect(useEditorStore.getState().allScripts.c?.enabled).toBe(true);
    expect(openScriptEditor).toHaveBeenCalledTimes(1);
    await user.tab();
    expect(button(/^Player, /)).toHaveFocus();
  });

  it('moves the focus to the row before, then to the filter, when the last rows go', async () => {
    const user = userEvent.setup();
    render(<ScriptExplorerPanel />);
    await user.click(button(/^Remove the script of Player$/));
    expect(row('Script of Enemy')).toHaveFocus();
    await user.click(button(/^Remove the script of Enemy$/));
    await user.click(button(/^Remove the script of Door$/));
    expect(screen.getByRole('textbox', { name: 'Filter scripts' })).toHaveFocus();
  });

  it('does the same in the library, and leaves the script of the selected object alone', async () => {
    const user = userEvent.setup();
    useEditorStore.setState({ primaryId: 'a' });
    saveScript('One', 'a');
    saveScript('Two', 'b');
    render(<ScriptExplorerPanel />);
    await user.click(button(/^Library/));
    button(/^Delete One$/).focus();
    await user.keyboard('{Enter}');
    expect(loadScripts().map((s) => s.name)).toEqual(['Two']);
    expect(row('Two')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(useEditorStore.getState().allScripts.a?.source).toBe('x');
    expect(loadScripts().map((s) => s.name)).toEqual(['Two']);
  });
});
