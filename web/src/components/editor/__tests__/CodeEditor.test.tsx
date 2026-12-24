/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { CODE_EDITOR_PATH } from '@/lib/scripting/codeEditorFiles';
import { requestScriptFocus, useScriptFocus } from '@/lib/scripting/scriptFocus';
import { CODE_EDITOR_LOAD_TIMEOUT_MS, CODE_EDITOR_OFFER_MS, CodeEditor } from '../CodeEditor';

const monaco = vi.hoisted(() => ({ config: vi.fn(), init: vi.fn() }));
vi.mock('@monaco-editor/react', () => ({
  loader: monaco,
  Editor: ({ value, onChange, onMount }: {
    value: string; onChange: (value?: string) => void; onMount: (editor: unknown, monaco: unknown) => void;
  }) => (
    <button data-testid="monaco" ref={(element) => { if (element) onMount(element, {}); }} onClick={() => onChange(undefined)}>
      {value}
    </button>
  ),
}));

const props = { value: 'let a = 1;', onChange: vi.fn(), onMount: vi.fn(), options: {} };
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

describe('CodeEditor (#10687)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    cleanup();
    useScriptFocus.setState({ opener: null, wanted: false });
    vi.useRealTimers();
    vi.restoreAllMocks();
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

  it('offers the plain field when the editor takes long, and keeps to that choice', async () => {
    let arrive: (value: unknown) => void = () => undefined;
    monaco.init.mockReturnValue(new Promise((resolve) => { arrive = resolve; }));
    render(<CodeEditor {...props} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(CODE_EDITOR_OFFER_MS - 1); });
    expect(screen.queryByRole('button')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    fireEvent.click(screen.getByRole('button', { name: 'Write in a plain text field instead' }));
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Script code' }));
    expect(screen.queryByText(/could not be loaded/)).toBeNull();
    arrive({});
    await settle();
    expect(screen.getByRole('textbox', { name: 'Script code' })).not.toBeNull();
  });

  describe('focus for someone who asked for the script (#10689)', () => {
    it('takes the focus when it has loaded, and only then', async () => {
      monaco.init.mockResolvedValue({});
      requestScriptFocus();
      render(<CodeEditor {...props} />);
      expect(document.activeElement).toBe(document.body);
      await settle();
      expect(document.activeElement).toBe(screen.getByTestId('monaco'));
      expect(useScriptFocus.getState().wanted).toBe(false);
    });

    it('leaves the focus alone when nobody asked', async () => {
      monaco.init.mockResolvedValue({});
      render(<CodeEditor {...props} />);
      await settle();
      expect(document.activeElement).toBe(document.body);
    });

    it('takes the focus in an editor that is open already', async () => {
      monaco.init.mockResolvedValue({});
      render(<CodeEditor {...props} />);
      await settle();
      act(() => requestScriptFocus());
      expect(document.activeElement).toBe(screen.getByTestId('monaco'));
    });

    it('gives it to the plain text field when the editor cannot load', async () => {
      monaco.init.mockRejectedValue(new Error('blocked'));
      requestScriptFocus();
      render(<CodeEditor {...props} />);
      await settle();
      expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Script code' }));
    });

    it('does not take it from someone who began to type elsewhere', async () => {
      monaco.init.mockResolvedValue({});
      requestScriptFocus();
      render(<><input aria-label="Chat" /><CodeEditor {...props} /></>);
      const chat = screen.getByRole('textbox', { name: 'Chat' });
      chat.focus();
      await settle();
      expect(document.activeElement).toBe(chat);
      expect(useScriptFocus.getState().wanted).toBe(false);
    });
  });
});
