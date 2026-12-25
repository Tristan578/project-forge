// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { saveSceneToCloud } from '@/lib/projects/cloudSave';
import { downloadSceneFile } from '@/lib/sceneFile';
import { setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { EditorErrorBoundary } from '../EditorErrorBoundary';
import { WasmErrorBoundary } from '../WasmErrorBoundary';

vi.mock('@/lib/monitoring/sentry-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/monitoring/sentry-client')>()), captureException: vi.fn(),
}));
vi.mock('@/lib/projects/cloudSave', () => ({ saveSceneToCloud: vi.fn() }));
vi.mock('@/lib/sceneFile', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/sceneFile')>()), downloadSceneFile: vi.fn() }));

const SCENE = '{"entities":[{"name":"Rock"}]}';
const Broken = (): never => { throw new Error('The editor is broken'); };

/** An engine that still answers, or not. */
function startEngine(answers = true) {
  setCommandDispatcher((command: string, payload: unknown) => {
    if (command === 'export_scene' && answers) {
      const { requestId } = payload as { requestId?: string };
      queueMicrotask(() => window.dispatchEvent(new CustomEvent('forge:scene-exported', { detail: { json: SCENE, name: 'Cave', requestId } })));
    }
    return { success: true };
  });
}
const show = (Boundary: typeof EditorErrorBoundary | typeof WasmErrorBoundary = EditorErrorBoundary) => render(<Boundary><Broken /></Boundary>);
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('the page in the place of a broken editor (#10789)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    startEngine();
    useEditorStore.setState({ projectId: 'p1', sceneLoadError: null });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    setCommandDispatcher(null as never);
    useEditorStore.setState({ projectId: null, sceneLoadError: null });
  });

  it.each([['Something went wrong', EditorErrorBoundary], ['Engine Error', WasmErrorBoundary]] as const)('%s: saves the project', async (title, Boundary) => {
    vi.mocked(saveSceneToCloud).mockResolvedValue({ ok: true, savedAt: 'now' });
    show(Boundary);
    expect(screen.getByRole('heading', { name: title })).toBeInTheDocument();
    press('Save project');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Your project is saved.'));
    expect(vi.mocked(saveSceneToCloud).mock.calls[0].slice(0, 3)).toEqual(['p1', 'Cave', SCENE]);
  });

  it('replaces no newer version, and says what to do then', async () => {
    vi.mocked(saveSceneToCloud).mockResolvedValue({ ok: false, conflict: {} as never });
    show();
    press('Save project');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('nothing was replaced. Download your scene'));
  });

  it('downloads the scene, also without a project', async () => {
    useEditorStore.setState({ projectId: null });
    show();
    expect(screen.queryByRole('button', { name: 'Save project' })).toBeNull();
    press('Download scene');
    await waitFor(() => expect(downloadSceneFile).toHaveBeenCalledExactlyOnceWith(SCENE, 'Cave'));
  });

  it('says so when the engine has failed as well', async () => {
    vi.useFakeTimers();
    startEngine(false);
    show();
    press('Save project');
    await vi.advanceTimersByTimeAsync(11_000);
    vi.useRealTimers();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('The engine does not answer any more'));
    expect(saveSceneToCloud).not.toHaveBeenCalled();
  });

  it('offers nothing when the engine does not hold the scene of the author', () => {
    useEditorStore.setState({ sceneLoadError: { reason: 'It could not be read.', at: 0 } });
    show();
    expect(screen.queryByRole('button', { name: /Save project|Download scene/ })).toBeNull();
  });
});
