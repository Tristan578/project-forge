/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEditorStore } from '@/stores/editorStore';
import { dismissToast, showLoading } from '@/lib/toast';
import { createEditorSessionHost } from '../editorScriptHost';

const mockLoading = vi.hoisted((): { promise: Promise<void> | null } => ({ promise: null }));
vi.mock('../scriptWorkerLoader', () => ({ newScriptWorker: vi.fn(), loadScriptWorker: () => mockLoading.promise }));
vi.mock('@/lib/toast', () => ({ dismissToast: vi.fn(), showLoading: vi.fn(), showError: vi.fn() }));

describe('while the scripts are on their way', () => {
  const before = useEditorStore.getState();
  let arrived = () => {};
  const wait = () => createEditorSessionHost({}, vi.fn(), vi.fn()).scripts()?.loading?.();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(showLoading).mockClear();
    vi.mocked(dismissToast).mockClear();
    mockLoading.promise = new Promise((resolve) => { arrived = resolve; });
    useEditorStore.setState({ engineMode: 'play', allScripts: { hero: { source: 'x()', enabled: true } } });
  });
  afterEach(() => {
    vi.useRealTimers();
    useEditorStore.setState(before, true);
  });

  it('says so after a moment, and stops saying it when they are there', async () => {
    void wait();
    vi.advanceTimersByTime(400);
    expect(showLoading).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(showLoading).toHaveBeenCalledExactlyOnceWith('Loading your scripts…', expect.anything());
    expect(dismissToast).not.toHaveBeenCalled();
    arrived();
    await vi.advanceTimersByTimeAsync(0);
    expect(dismissToast).toHaveBeenCalledTimes(1);
  });

  it('stops saying it when the game is stopped first', () => {
    void wait();
    vi.advanceTimersByTime(600);
    useEditorStore.setState({ engineMode: 'edit' });
    expect(dismissToast).toHaveBeenCalledTimes(1);
  });

  it('says nothing in a game without scripts, or when they are there already', () => {
    useEditorStore.setState({ allScripts: {} });
    void wait();
    mockLoading.promise = null;
    useEditorStore.setState({ allScripts: { hero: { source: 'x()', enabled: true } } });
    expect(wait()).toBeNull();
    vi.advanceTimersByTime(1000);
    expect(showLoading).not.toHaveBeenCalled();
  });
});
