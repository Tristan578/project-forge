/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { CODE_EDITOR_PATH } from '@/lib/scripting/codeEditorFiles';
import { CODE_EDITOR_LOAD_TIMEOUT_MS, CodeEditor } from '../CodeEditor';

const monaco = vi.hoisted(() => ({ config: vi.fn(), init: vi.fn() }));
vi.mock('@monaco-editor/react', () => ({
  loader: monaco,
  Editor: ({ value, onChange }: { value: string; onChange: (value?: string) => void }) => (
    <button data-testid="monaco" onClick={() => onChange(undefined)}>{value}</button>
  ),
}));

const props = { documentId: 'scene/a', value: 'let a = 1;', onChange: vi.fn(), onMount: vi.fn(), options: {} };
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

describe('CodeEditor (#10687)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // Undo would otherwise put the code of the last object into this one.
  it('starts a new editor for another script', async () => {
    monaco.init.mockResolvedValue({});
    const { rerender } = render(<CodeEditor {...props} />);
    await settle();
    const first = screen.getByTestId('monaco');
    rerender(<CodeEditor {...props} value="let b;" />);
    expect(screen.getByTestId('monaco')).toBe(first);
    rerender(<CodeEditor {...props} documentId="scene/b" />);
    expect(screen.getByTestId('monaco')).not.toBe(first);
  });

  it('loads the editor from our own site, then shows it', async () => {
    monaco.init.mockResolvedValue({});
    render(<CodeEditor {...props} />);
    expect(screen.getByRole('status').textContent).toBe('Loading the code editor...');
    await settle();
    expect(monaco.config).toHaveBeenCalledWith({ paths: { vs: CODE_EDITOR_PATH } });
    expect(CODE_EDITOR_PATH.startsWith('/')).toBe(true);
    expect(screen.getByTestId('monaco').textContent).toBe('let a = 1;');
  });

  it('passes an emptied editor on as empty text', async () => {
    monaco.init.mockResolvedValue({});
    render(<CodeEditor {...props} />);
    await settle();
    fireEvent.click(screen.getByTestId('monaco'));
    expect(props.onChange).toHaveBeenCalledWith('');
  });

  it('gives a plain text field and the reason when the editor cannot load', async () => {
    monaco.init.mockRejectedValue(new Error('blocked'));
    render(<CodeEditor {...props} />);
    await settle();
    expect(screen.getByRole('status').textContent).toContain('could not be loaded');
    const plain = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Script code' });
    expect(plain.value).toBe('let a = 1;');
    fireEvent.change(plain, { target: { value: 'let a = 2;' } });
    expect(props.onChange).toHaveBeenCalledWith('let a = 2;');
  });

  it('stops waiting for an editor that never answers, and does not swap the field for a late one', async () => {
    let arrive: (value: unknown) => void = () => undefined;
    monaco.init.mockReturnValue(new Promise((resolve) => { arrive = resolve; }));
    render(<CodeEditor {...props} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(CODE_EDITOR_LOAD_TIMEOUT_MS - 1); });
    expect(screen.queryByRole('textbox')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.getByRole('textbox', { name: 'Script code' })).not.toBeNull();
    arrive({});
    await settle();
    expect(screen.queryByTestId('monaco')).toBeNull();
  });
});
