/**
 * Ctrl+S and Ctrl+P use what the author is still typing (#10643).
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { useEditorStore } from '@/stores/editorStore';
import { NumberInput } from '../NumberInput';
import { SceneToolbar } from '../SceneToolbar';
import { ScriptEditorPanel } from '../ScriptEditorPanel';
import { Sidebar } from '../Sidebar';

vi.mock('next/dynamic', () => ({
  __esModule: true,
  default: () => function CodeEditor({ value, onChange }: { value?: string; onChange?: (value: string) => void }) {
    return <textarea aria-label="Code" value={value} onChange={(e) => onChange?.(e.target.value)} />;
  },
}));

const before = useEditorStore.getState();
let log: string[];

/** Two frames, because the action waits for the engine. */
async function frames() {
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  });
}

beforeEach(() => {
  log = [];
  useEditorStore.setState({
    engineMode: 'edit',
    projectId: null,
    sceneLoadError: null,
    saveScene: () => { log.push('save'); },
    play: () => { log.push('play'); return true; },
    stop: () => { log.push('stop'); },
    setScript: (id, source) => { log.push(`script ${id}: ${source}`); },
  });
});
afterEach(() => {
  cleanup();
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
});
