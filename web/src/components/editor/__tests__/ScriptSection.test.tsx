/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { starterScript } from '@/lib/scripting/starterScript';
import { useChatStore } from '@/stores/chatStore';
import { useEditorStore } from '@/stores/editorStore';
import * as toast from '@/lib/toast';
import { hasScriptDrafts, keepScriptDraft } from '@/stores/scriptDraftStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { ScriptSection } from '../ScriptSection';

const openScriptEditor = vi.fn();
const script = () => useEditorStore.getState().allScripts['ent-1'];

describe('ScriptSection (#10689)', () => {
  beforeEach(() => {
    openScriptEditor.mockClear();
    useEditorStore.setState({ allScripts: {} });
    useWorkspaceStore.setState({ openScriptEditor });
    useChatStore.setState({ rightPanelTab: 'inspector' });
  });
  afterEach(() => cleanup());

  it('Add Script gives the object a start script and opens it in both layouts', () => {
    render(<ScriptSection entityId="ent-1" entityName="Player" />);
    fireEvent.click(screen.getByRole('button', { name: 'Add Script' }));
    expect(script()).toEqual({ source: starterScript('Player'), enabled: true, template: undefined });
    expect(openScriptEditor).toHaveBeenCalledWith('ent-1', 'Player');
    expect(useChatStore.getState().rightPanelTab).toBe('script');
  });

  it('opens a script that is there without changing it', () => {
    const own = { source: 'mine', enabled: true };
    useEditorStore.setState({ allScripts: { 'ent-1': own } });
    render(<ScriptSection entityId="ent-1" entityName="Player" />);
    expect(screen.queryByRole('button', { name: 'Add Script' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open Script' }));
    expect(script()).toBe(own);
    expect(openScriptEditor).toHaveBeenCalledWith('ent-1', 'Player');
  });

  it('switches a script off and on, and keeps its code and template', () => {
    useEditorStore.setState({ allScripts: { 'ent-1': { source: 'mine', enabled: true, template: 'coin' } } });
    render(<ScriptSection entityId="ent-1" entityName="Player" />);
    const toggle = screen.getByRole<HTMLInputElement>('switch', { name: 'Script on' });
    expect(toggle.checked).toBe(true);
    fireEvent.click(toggle);
    expect(script()).toEqual({ source: 'mine', enabled: false, template: 'coin' });
    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);
    expect(script()).toEqual({ source: 'mine', enabled: true, template: 'coin' });
  });

  it('asks to read a script that is off before it is turned on', () => {
    useEditorStore.setState({ allScripts: { 'ent-1': { source: 'mine', enabled: false } } });
    render(<ScriptSection entityId="ent-1" entityName="Player" />);
    expect(screen.getByText(/open and read it before\s+you turn it on/)).not.toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Script on' }));
    expect(screen.queryByText(/open and read it/)).toBeNull();
  });

  it('removes unsaved code with its script, without calling it a change from elsewhere', () => {
    const notice = vi.spyOn(toast, 'showInfo');
    useEditorStore.setState({
      allScripts: { 'ent-1': { source: 'mine', enabled: true } },
      sceneGraph: { rootIds: ['ent-1'], nodes: { 'ent-1': { entityId: 'ent-1', name: 'Player', parentId: null, children: [], components: [], visible: true } } },
    });
    keepScriptDraft('ent-1', { source: 'not saved', base: 'mine' });
    render(<ScriptSection entityId="ent-1" entityName="Player" />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove script' }));
    expect(hasScriptDrafts()).toBe(false);
    expect(notice).not.toHaveBeenCalled();
  });

  it('removes a script and offers to add one again', () => {
    useEditorStore.setState({ allScripts: { 'ent-1': { source: 'mine', enabled: true } } });
    render(<ScriptSection entityId="ent-1" entityName="Player" />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove script' }));
    expect(script()).toBeUndefined();
    expect(screen.getByRole('button', { name: 'Add Script' })).not.toBeNull();
  });
});
