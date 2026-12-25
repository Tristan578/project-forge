/**
 * Ctrl+S and Ctrl+P use what the author is still typing (#10643).
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { offerEngineAnswer } from '@/lib/engine/engineAnswers';
import { useEditorStore, setCommandDispatcher } from '@/stores/editorStore';
import { Celebration } from '@/components/ui/Celebration';
import { CustomWgslEditor } from '../CustomWgslEditor';
import { NumberInput } from '../NumberInput';
import { PlayControls } from '../PlayControls';
import { SceneToolbar } from '../SceneToolbar';
import { ScriptEditorPanel } from '../ScriptEditorPanel';
import { Sidebar } from '../Sidebar';
import { TerrainInspector } from '../TerrainInspector';
import { dropScriptDrafts, useScriptDraftStore } from '@/stores/scriptDraftStore';
import { showInfo, showSuccess } from '@/lib/toast';

vi.mock('@/lib/toast', async (importOriginal) => ({ ...await importOriginal<object>(), showInfo: vi.fn(), showSuccess: vi.fn() }));
vi.mock('../CodeEditor', () => ({
  CodeEditor: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <textarea aria-label="Code" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

const before = useEditorStore.getState();
let log: string[];
const nodes = Object.fromEntries(['e1', 'a', 'b'].map((entityId) => [entityId, {
  entityId, name: entityId.toUpperCase(), parentId: null, children: [], components: [], visible: true,
}]));
const graph = (all: typeof nodes) => ({ ...before.sceneGraph, nodes: all, rootIds: Object.keys(all) });

/** The engine answers a query in its next frame. */
async function frames() {
  await act(async () => {
    offerEngineAnswer('QUERY_POST_PROCESSING', {});
    await vi.advanceTimersByTimeAsync(5);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  log = [];
  vi.mocked(showInfo).mockClear();
  setCommandDispatcher(() => ({ success: true }));
  useEditorStore.setState({
    engineMode: 'edit',
    projectId: null,
    sceneLoadError: null,
    sceneGraph: graph(nodes),
    saveScene: () => { log.push('save'); },
    play: () => { log.push('play'); return true; },
    stop: () => { log.push('stop'); },
    setScript: (id, source) => { log.push(`script ${id}: ${source}`); },
  });
});
afterEach(() => {
  cleanup();
  dropScriptDrafts([...useScriptDraftStore.getState().drafts.keys()]);
  vi.useRealTimers();
  useEditorStore.setState(before, true);
});

const field = () => <NumberInput value={1} precision={0} ariaLabel="Size" onChange={(v) => log.push(`size ${v}`)} />;

function typeInto(label: string, value: string) {
  const element = screen.getByLabelText(label);
  element.focus();
  fireEvent.change(element, { target: { value } });
  return element;
}

describe('keyboard save and play', () => {
  it.each([{ ctrlKey: true }, { metaKey: true }])('saves the value that is still being typed (%j)', async (modifier) => {
    render(<>{field()}<SceneToolbar /></>);
    const element = typeInto('Size', '7');
    expect(fireEvent.keyDown(element, { key: 's', ...modifier })).toBe(false);
    await frames();
    expect(log).toEqual(['size 7', 'save']);
  });

  it('plays with the value that is still being typed, and does not print the page', async () => {
    render(<>{field()}<Sidebar /></>);
    const element = typeInto('Size', '7');
    expect(fireEvent.keyDown(element, { key: 'p', ctrlKey: true })).toBe(false);
    await frames();
    expect(log).toEqual(['size 7', 'play']);
  });

  it('starts Play once when the shortcut is pressed twice', async () => {
    useEditorStore.setState({ play: () => { log.push('play'); useEditorStore.setState({ engineMode: 'play' }); return true; } });
    render(<>{field()}<Sidebar /></>);
    const element = typeInto('Size', '7');
    fireEvent.keyDown(element, { key: 'p', ctrlKey: true });
    fireEvent.keyDown(element, { key: 'p', ctrlKey: true });
    await frames();
    expect(log.filter((entry) => entry === 'play')).toHaveLength(1);
  });

  it('saves the script draft with the scene', async () => {
    useEditorStore.setState({
      primaryId: 'e1', primaryName: 'Player', allScripts: { e1: { source: 'old', enabled: true } },
    });
    render(<><ScriptEditorPanel /><SceneToolbar /></>);
    const element = typeInto('Code', 'new');
    fireEvent.keyDown(element, { key: 's', ctrlKey: true });
    await frames();
    expect(log).toEqual(['script e1: new', 'save']);
  });

  it.each([
    ['Save', 'save', null],
    ['Play', 'play', null],
    // Shown only in a project, where Save goes to the cloud.
    ['Download as a file', 'save', 'project-1'],
  ])('the %s button takes the script draft along too', async (name, action, projectId) => {
    useEditorStore.setState({ projectId, saveToCloud: () => { log.push('cloud'); }, primaryId: 'e1', allScripts: { e1: { source: 'old', enabled: true } } });
    render(<><ScriptEditorPanel /><SceneToolbar /><PlayControls /></>);
    typeInto('Code', 'new');
    fireEvent.click(screen.getByRole('button', { name }));
    await frames();
    expect(log).toEqual(['script e1: new', action]);
  });

  // Two objects often have the same script: a duplicate, or two with the default one.
  it('saves a draft to the object it was typed for, after another one is selected', async () => {
    const same = { source: 'old', enabled: true };
    useEditorStore.setState({ primaryId: 'a', primaryName: 'A', allScripts: { a: same, b: { ...same, enabled: false } } });
    render(<><ScriptEditorPanel /><SceneToolbar /></>);
    typeInto('Code', 'new for a');
    act(() => useEditorStore.setState({ primaryId: 'b', primaryName: 'B' }));
    expect(screen.getByLabelText('Code')).toHaveValue('old');
    fireEvent.keyDown(screen.getByLabelText('Code'), { key: 's', ctrlKey: true });
    await frames();
    expect(log).toEqual(['script a: new for a', 'save']);
  });

  it('shows a draft again when its object is selected again', () => {
    useEditorStore.setState({ primaryId: 'a', primaryName: 'A', allScripts: { a: { source: 'x', enabled: true }, b: { source: 'y', enabled: true } } });
    render(<ScriptEditorPanel />);
    typeInto('Code', 'typed');
    act(() => useEditorStore.setState({ primaryId: 'b' }));
    act(() => useEditorStore.setState({ primaryId: 'a' }));
    expect(screen.getByLabelText('Code')).toHaveValue('typed');
    expect(screen.getByText('unsaved')).toBeInTheDocument();
  });

  it('keeps a script draft marked as unsaved during Play, and says so', async () => {
    useEditorStore.setState({ engineMode: 'play', primaryId: 'a', primaryName: 'A', allScripts: { a: { source: 'old', enabled: true } } });
    render(<><ScriptEditorPanel /><SceneToolbar /></>);
    fireEvent.keyDown(typeInto('Code', 'new'), { key: 's', ctrlKey: true });
    await frames();
    expect(log).toEqual(['save']);
    expect(screen.getByText('unsaved')).toBeInTheDocument();
    expect(showInfo).toHaveBeenCalledWith(expect.stringContaining('Press Stop'));
  });

  it('keeps a draft when the panel closes, and saves it from there', async () => {
    useEditorStore.setState({ primaryId: 'a', allScripts: { a: { source: 'old', enabled: true } } });
    const panel = render(<ScriptEditorPanel />);
    typeInto('Code', 'typed');
    panel.unmount();
    render(<SceneToolbar />);
    fireEvent.keyDown(document.body, { key: 's', ctrlKey: true });
    await frames();
    expect(log).toEqual(['script a: typed', 'save']);
  });

  it('keeps the draft of a deleted object until the delete is undone', async () => {
    useEditorStore.setState({ primaryId: 'a', allScripts: { a: { source: 'old', enabled: true } } });
    render(<><ScriptEditorPanel /><SceneToolbar /></>);
    typeInto('Code', 'typed');
    act(() => useEditorStore.setState({ primaryId: null, sceneGraph: graph({}) }));
    fireEvent.keyDown(document.body, { key: 's', ctrlKey: true });
    await frames();
    expect(log).toEqual(['save']);
    act(() => useEditorStore.setState({ primaryId: 'a', sceneGraph: graph(nodes) }));
    act(() => useEditorStore.getState().setEntityScript('a', { source: 'old', enabled: true }));
    expect(screen.getByLabelText('Code')).toHaveValue('typed');
  });

  it('says so when a change by the assistant replaces a draft', () => {
    useEditorStore.setState({ primaryId: 'a', allScripts: { a: { source: 'old', enabled: true } } });
    render(<ScriptEditorPanel />);
    typeInto('Code', 'typed');
    act(() => useEditorStore.getState().setEntityScript('a', { source: 'from the assistant', enabled: true }));
    expect(screen.getByLabelText('Code')).toHaveValue('from the assistant');
    expect(screen.queryByText('unsaved')).toBeNull();
    expect(showInfo).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('"A"'));
  });

  it('says how many scripts it saved when there were several', async () => {
    const old = { source: 'old', enabled: true };
    useEditorStore.setState({ primaryId: 'a', allScripts: { a: old, b: old } });
    render(<><ScriptEditorPanel /><SceneToolbar /></>);
    typeInto('Code', 'new a');
    act(() => useEditorStore.setState({ primaryId: 'b' }));
    fireEvent.keyDown(typeInto('Code', 'new b'), { key: 's', ctrlKey: true });
    await frames();
    expect(log).toEqual(['script a: new a', 'script b: new b', 'save']);
    expect(showSuccess).toHaveBeenCalledWith('2 scripts saved.');
  });

  it('goes on while the celebration is on the screen, which blocks nothing', async () => {
    render(<>{field()}<Celebration title="Done" message="" onDismiss={() => {}} /><SceneToolbar /></>);
    fireEvent.keyDown(typeInto('Size', '7'), { key: 's', ctrlKey: true });
    await frames();
    expect(log).toEqual(['size 7', 'save']);
  });

  it('sends a terrain value that waits for a pause, once', async () => {
    const terrain = { noiseType: 'perlin', octaves: 4, frequency: 0.03, amplitude: 0.5, heightScale: 10, seed: 1, resolution: 64, size: 50 } as const;
    useEditorStore.setState({
      primaryId: 't', terrainData: { t: terrain }, updateTerrain: (id, data) => { log.push(`terrain ${id} ${data.resolution}`); },
    });
    render(<><TerrainInspector /><SceneToolbar /></>);
    const field = screen.getAllByRole('combobox')[0];
    field.focus();
    fireEvent.change(field, { target: { value: '128' } });
    fireEvent.keyDown(field, { key: 's', ctrlKey: true });
    await frames();
    await vi.advanceTimersByTimeAsync(300);
    expect(log).toEqual(['terrain t 128', 'save']);
  });

  it('saves a custom shader draft, and makes none of an untouched editor', async () => {
    useEditorStore.setState({ customWgslSource: null, updateCustomWgslSource: (code) => { log.push(`shader ${code}`); } });
    render(<><CustomWgslEditor /><SceneToolbar /></>);
    fireEvent.keyDown(document.body, { key: 's', ctrlKey: true });
    expect(log).toEqual(['save']);
    const code = screen.getByDisplayValue('return base_color;');
    code.focus();
    fireEvent.change(code, { target: { value: 'return user_color;' } });
    fireEvent.keyDown(code, { key: 's', ctrlKey: true });
    await frames();
    expect(log).toEqual(['save', 'shader return user_color;', 'save']);
  });

  it('does not start Play from the chat or a dialog, nor for a held key', () => {
    render(<><div data-chat-panel><textarea aria-label="Chat" /></div>{field()}<Sidebar /></>);
    expect(fireEvent.keyDown(screen.getByLabelText('Chat'), { key: 'p', ctrlKey: true })).toBe(false);
    expect(fireEvent.keyDown(document.body, { key: 'p', ctrlKey: true, repeat: true })).toBe(false);
    const dialog = document.createElement('div');
    dialog.setAttribute('aria-modal', 'true');
    document.body.append(dialog);
    fireEvent.keyDown(document.body, { key: 'p', ctrlKey: true });
    dialog.remove();
    expect(log).toEqual([]);
  });
});
