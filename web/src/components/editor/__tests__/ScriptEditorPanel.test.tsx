/**
 * Tests for ScriptEditorPanel — no entity, no script, has script states,
 * add/remove script, template selection, enable toggle, save, console, view modes.
 *
 * @vitest-environment jsdom
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@/test/utils/componentTestUtils';
import { ScriptEditorPanel } from '../ScriptEditorPanel';
import { useEditorStore } from '@/stores/editorStore';
import { compileGraph } from '@/lib/scripting/graphCompiler';
import { withBlocks } from '@/lib/scripting/visualScriptSource';
import type { VisualScriptGraph } from '@/lib/scripting/visualScriptTypes';

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: vi.fn(() => ({})),
}));

vi.mock('next/dynamic', () => ({
  __esModule: true,
  default: () => {
    const Placeholder = () => <div data-testid="monaco-editor">Monaco Editor</div>;
    Placeholder.displayName = 'MonacoEditor';
    return Placeholder;
  },
}));

vi.mock('../CodeEditor', () => ({
  CodeEditor: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <textarea aria-label="Script code" value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}));

vi.mock('../VisualScriptEditor', () => ({
  VisualScriptEditor: ({ graph, onCompile }: { graph: VisualScriptGraph; onCompile: (graph: VisualScriptGraph) => void }) => (
    <button onClick={() => onCompile({ ...graph, nodes: graph.nodes.slice(0, 1) })}>{graph.nodes.map((n) => n.id).join(' ') || 'no blocks'}</button>
  ),
}));

vi.mock('@/lib/scripting/scriptTemplates', () => ({
  SCRIPT_TEMPLATES: [
    { id: 'movement', name: 'Movement', description: 'Basic movement', source: 'function onUpdate(dt) { /* movement */ }' },
    { id: 'shooter', name: 'Shooter', description: 'Shoot projectiles', source: 'function onUpdate(dt) { /* shooter */ }' },
  ],
}));

vi.mock('@/lib/scripting/forgeTypes', () => ({
  FORGE_TYPE_DEFINITIONS: 'declare const forge: any;',
}));

vi.mock('@/lib/scripting/graphCompiler', () => ({
  compileGraph: vi.fn(() => ({ success: true, code: '', errors: [] })),
}));

const mockSetScript = vi.fn();
const mockRemoveScript = vi.fn();
const mockApplyScriptTemplate = vi.fn();
const mockClearScriptLogs = vi.fn();

function setupStore(overrides: {
  primaryId?: string | null;
  primaryName?: string | null;
  primaryScript?: { source: string; enabled: boolean } | null;
  allScripts?: Record<string, { source: string; enabled: boolean } | undefined>;
  scriptLogs?: Array<{ entityId: string; level: string; message: string }>;
} = {}) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.mocked(useEditorStore).mockImplementation((selector: any) => {
    const state = {
      primaryId: 'primaryId' in overrides ? overrides.primaryId : 'ent-1',
      primaryName: overrides.primaryName ?? 'Player',
      primaryScript: 'primaryScript' in overrides ? overrides.primaryScript : null,
      allScripts: overrides.allScripts ?? {},
      scriptLogs: overrides.scriptLogs ?? [],
      setScript: mockSetScript,
      removeScript: mockRemoveScript,
      applyScriptTemplate: mockApplyScriptTemplate,
      clearScriptLogs: mockClearScriptLogs,
    };
    return selector(state);
  });
}

describe('ScriptEditorPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  // ── No entity selected ────────────────────────────────────────────────

  it('shows empty state when no entity selected', () => {
    setupStore({ primaryId: null });
    render(<ScriptEditorPanel />);
    expect(screen.getByText('Select an entity to edit its script').textContent).toBe('Select an entity to edit its script');
  });

  it('shows forge API hints in empty state', () => {
    setupStore({ primaryId: null });
    render(<ScriptEditorPanel />);
    expect(screen.getByText('forge.transform').textContent).toBe('forge.transform');
    expect(screen.getByText('forge.input').textContent).toBe('forge.input');
    expect(screen.getByText('forge.physics').textContent).toBe('forge.physics');
  });

  // ── Entity selected, no script ────────────────────────────────────────

  it('shows No script attached message', () => {
    setupStore();
    render(<ScriptEditorPanel />);
    expect(screen.getByText('No scripts').textContent).toBe('No scripts');
  });

  it('shows Add Script button', () => {
    setupStore();
    render(<ScriptEditorPanel />);
    expect(screen.getByText('Add Script').textContent).toBe('Add Script');
  });

  it('adds default script on Add Script click', () => {
    setupStore();
    render(<ScriptEditorPanel />);
    fireEvent.click(screen.getByText('Add Script'));
    expect(mockSetScript).toHaveBeenCalledWith('ent-1', expect.stringContaining('function onStart'), true);
  });

  it('shows script templates in no-script state', () => {
    setupStore();
    render(<ScriptEditorPanel />);
    expect(screen.getByText('Movement').textContent).toBe('Movement');
    expect(screen.getByText('Shooter').textContent).toBe('Shooter');
  });

  it('applies template on template click', () => {
    setupStore();
    render(<ScriptEditorPanel />);
    fireEvent.click(screen.getByText('Movement'));
    expect(mockApplyScriptTemplate).toHaveBeenCalledWith(
      'ent-1',
      'movement',
      expect.stringContaining('movement'),
    );
  });

  // Opening the panel on an object that already had a script showed no code, and the switch
  // beside it then stored that emptiness (#10687).
  it('opens with the code of the selected object, and On/Off keeps that code', () => {
    const source = 'function onUpdate(dt) { forge.log(dt); }';
    setupStore({ allScripts: { 'ent-1': { source, enabled: false } } });
    render(<ScriptEditorPanel />);
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Script code' }).value).toBe(source);
    const on = screen.getByRole<HTMLInputElement>('checkbox', { name: 'On' });
    expect(on.checked).toBe(false);
    fireEvent.click(on);
    expect(mockSetScript).toHaveBeenCalledWith('ent-1', source, true);
  });

  // ── Entity has script ─────────────────────────────────────────────────

  it('renders editor header with entity name', () => {
    setupStore({
      allScripts: { 'ent-1': { source: 'function onStart() {}', enabled: true } },
    });
    render(<ScriptEditorPanel />);
    expect(screen.getByText('Player').textContent).toBe('Player');
  });

  it('renders Code and Graph view mode tabs', () => {
    setupStore({
      allScripts: { 'ent-1': { source: 'function onStart() {}', enabled: true } },
    });
    render(<ScriptEditorPanel />);
    expect(screen.getByText('Code').textContent).toBe('Code');
    expect(screen.getByText('Graph').textContent).toBe('Graph');
  });

  it('renders console section', () => {
    setupStore({
      allScripts: { 'ent-1': { source: 'function onStart() {}', enabled: true } },
    });
    render(<ScriptEditorPanel />);
    expect(screen.getByText('Console').textContent).toBe('Console');
    expect(screen.getByText('No output yet').textContent).toBe('No output yet');
  });

  it('shows script logs in console', () => {
    setupStore({
      allScripts: { 'ent-1': { source: 'code', enabled: true } },
      scriptLogs: [
        { entityId: 'ent-1', level: 'info', message: 'Script started!' },
        { entityId: 'ent-1', level: 'error', message: 'Null reference' },
      ],
    });
    render(<ScriptEditorPanel />);
    expect(screen.getByText('Script started!').textContent).toBe('Script started!');
    expect(screen.getByText('Null reference').textContent).toBe('Null reference');
  });

  /**
   * THE WILDCARD CHANNEL, which had no producer until #9284.
   *
   * The console filters to `l.entityId === primaryId || l.entityId === '*'`,
   * and nothing had ever emitted `'*'` — so the three runner messages that are
   * not attributable to one entity (an engine refusal, the infinite-loop
   * watchdog, and a command blocked by the allowlist) were written to a channel
   * with no reader. Each of those is exactly the message an author needs when
   * their script silently does nothing.
   *
   * This asserts the CONSUMER half, and `useScriptRunner.test.ts` asserts the
   * three producers emit `'*'` — both halves are needed, and for one round only
   * this half existed while the docstring claimed the other did too. Reverting
   * any producer to `'engine'` / `''` / `'unknown'` left every suite green,
   * because this test supplies `'*'` itself. That is lessons-learned #16 (a pin
   * guarding the one thing nothing else can) reached through #17 (a claim about
   * coverage nobody checked). Both were verified by mutation this time.
   */
  it('shows a wildcard log whatever entity is selected', () => {
    setupStore({
      primaryId: 'ent-1',
      allScripts: { 'ent-1': { source: 'code', enabled: true } },
      scriptLogs: [
        { entityId: '*', level: 'error', message: 'Blocked command "set_velocity2d"' },
        { entityId: 'someone-else', level: 'info', message: 'Not for this entity' },
      ],
    });
    render(<ScriptEditorPanel />);
    expect(screen.getByText('Blocked command "set_velocity2d"')).toBeTruthy();
    // The filter still filters: a log owned by another entity stays hidden.
    expect(screen.queryByText('Not for this entity')).toBeNull();
  });

  it('clears logs on Clear click', () => {
    setupStore({
      allScripts: { 'ent-1': { source: 'code', enabled: true } },
      scriptLogs: [{ entityId: 'ent-1', level: 'info', message: 'log' }],
    });
    render(<ScriptEditorPanel />);
    fireEvent.click(screen.getByText('Clear'));
    expect(mockClearScriptLogs).toHaveBeenCalledOnce();
  });

  it('hides console on Hide click', () => {
    setupStore({
      allScripts: { 'ent-1': { source: 'code', enabled: true } },
    });
    render(<ScriptEditorPanel />);
    fireEvent.click(screen.getByText('Hide'));
    expect(screen.queryByText('Console')).toBeNull();
    expect(screen.getByText(/Show Console/)).toBeInTheDocument();
  });

  it('shows console again on Show Console click', () => {
    setupStore({
      allScripts: { 'ent-1': { source: 'code', enabled: true } },
    });
    render(<ScriptEditorPanel />);
    fireEvent.click(screen.getByText('Hide'));
    fireEvent.click(screen.getByText(/Show Console/));
    expect(screen.getByText('Console').textContent).toBe('Console');
  });

  it('removes script on Remove button click', () => {
    setupStore({
      allScripts: { 'ent-1': { source: 'code', enabled: true } },
    });
    render(<ScriptEditorPanel />);
    fireEvent.click(screen.getByTitle('Remove script'));
    expect(mockRemoveScript).toHaveBeenCalledWith('ent-1');
  });

  it('renders enable toggle checkbox', () => {
    setupStore({
      allScripts: { 'ent-1': { source: 'code', enabled: true } },
    });
    render(<ScriptEditorPanel />);
    const checkbox = document.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox).not.toBeNull();
    expect(checkbox.checked).toBe(true);
  });

  it('renders template dropdown in editor header', () => {
    setupStore({
      allScripts: { 'ent-1': { source: 'code', enabled: true } },
    });
    render(<ScriptEditorPanel />);
    const selects = document.querySelectorAll('select');
    const templateSelect = Array.from(selects).find((s) =>
      Array.from(s.options).some((o) => o.textContent === 'Movement'),
    );
    expect(templateSelect).not.toBeNull();
  });

  it('shows the blocks of the object in the graph, and saves them with the code (#10678)', async () => {
    const node = (id: string) => ({ id, type: 'OnStart', position: { x: 0, y: 0 }, data: {} });
    const graph = { nodes: [node('first'), node('second')], edges: [] };
    setupStore({ allScripts: { 'ent-1': { source: withBlocks('old()', graph), enabled: false } } });
    const { rerender } = render(<ScriptEditorPanel />);
    fireEvent.click(screen.getByText('Graph'));

    vi.mocked(compileGraph).mockReturnValueOnce({ success: true, code: 'made()', errors: [], warnings: [] });
    fireEvent.click(await screen.findByText('first second'));
    const edited = { nodes: [node('first')], edges: [] };
    expect(compileGraph).toHaveBeenCalledWith(edited);
    expect(mockSetScript).toHaveBeenCalledExactlyOnceWith('ent-1', withBlocks('made()', edited), false);

    setupStore({ primaryId: 'ent-2', allScripts: { 'ent-2': { source: 'code()', enabled: true } } });
    rerender(<ScriptEditorPanel />);
    expect(screen.getByText('no blocks')).toBeInTheDocument();
  });

  it('should keep the script and say why when the blocks cannot be compiled', async () => {
    const node = (id: string) => ({ id, type: 'Delay', position: { x: 0, y: 0 }, data: {} });
    const source = withBlocks('old()', { nodes: [node('first')], edges: [] });
    setupStore({ allScripts: { 'ent-1': { source, enabled: true } } });
    const { rerender } = render(<ScriptEditorPanel />);
    fireEvent.click(screen.getByText('Graph'));

    const error = { nodeId: 'first', message: 'No code can be made for the block "Delay" here.' };
    vi.mocked(compileGraph).mockReturnValueOnce({ success: false, code: '', errors: [error, error], warnings: [] });
    fireEvent.click(await screen.findByText('first'));
    expect(mockSetScript).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('The script was not changed. No code can be made for the block "Delay" here.');

    // It belongs to this object, and is gone after a compile that works.
    setupStore({ primaryId: 'ent-2', allScripts: { 'ent-1': { source, enabled: true } } });
    rerender(<ScriptEditorPanel />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    setupStore({ allScripts: { 'ent-1': { source, enabled: true } } });
    rerender(<ScriptEditorPanel />);
    fireEvent.click(await screen.findByText('first'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
