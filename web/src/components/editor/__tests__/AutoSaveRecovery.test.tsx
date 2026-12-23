/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, cleanup, fireEvent } from '@/test/utils/componentTestUtils';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { AutoSaveRecovery } from '../AutoSaveRecovery';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: vi.fn(() => ({})),
}));

vi.mock('@/hooks/useEngine', () => ({
  getWasmModule: vi.fn(() => null),
}));

const releaseHold = vi.hoisted(() => vi.fn());
vi.mock('@/lib/storage/autoSave', () => ({
  loadAutoSaveEntry: vi.fn().mockResolvedValue(null),
  deleteAutoSaveEntry: vi.fn().mockResolvedValue(undefined),
  holdRecoveryCopy: vi.fn(() => releaseHold),
}));

vi.mock('lucide-react', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('lucide-react');
  return Object.fromEntries(Object.keys(actual).map(k => [k, () => null]));
});

vi.mock('@/lib/toast', () => ({
  showError: vi.fn(),
  showPersistentError: vi.fn(),
  dismissToast: vi.fn(),
}));

import { useEditorStore } from '@/stores/editorStore';
import { getWasmModule } from '@/hooks/useEngine';
import { loadAutoSaveEntry, deleteAutoSaveEntry, holdRecoveryCopy } from '@/lib/storage/autoSave';
import { showError, showPersistentError } from '@/lib/toast';
import { EngineDispatchThrewError, ENGINE_THREW_RELOAD_GUIDANCE } from '@/lib/scenes/engineDispatchThrew';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const NOW = new Date('2026-01-15T12:00:00Z').getTime();
const ONE_HOUR_AGO = new Date(NOW - 60 * 60 * 1000).toISOString();
const TWO_DAYS_AGO = new Date(NOW - 49 * 60 * 60 * 1000).toISOString();

function makeEntry(savedAt = ONE_HOUR_AGO) {
  return {
    sceneJson: '{"entities":[]}',
    sceneName: 'Test Scene',
    savedAt,
    projectId: 'proj-1',
  };
}

function mockStore(overrides: Record<string, unknown> = {}) {
  const state: Record<string, unknown> = {
    projectId: 'proj-1',
    lastCloudSave: null,
    loadScene: vi.fn(),
    sceneLoadRefusal: vi.fn(() => null),
    setSceneName: vi.fn(),
    ...overrides,
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.mocked(useEditorStore).mockImplementation((selector: any) => selector(state));
}

/**
 * A `loadScene` that refuses, and a `sceneLoadRefusal` that only knows the
 * refusal once that load has run — as in the real slice, which resets the
 * record at the top of every `loadScene`. A caller that read the cause BEFORE
 * loading would get `null` here.
 */
function refusingLoad(refusal: unknown) {
  let loaded = false;
  return {
    loadScene: vi.fn(() => { loaded = true; return false; }),
    sceneLoadRefusal: vi.fn(() => (loaded ? refusal : null)),
  };
}

// Advance time enough for the async loadAutoSaveEntry promise to resolve and
// React effects to flush. Does NOT run any setInterval timers.
async function flushPromises() {
  await vi.advanceTimersByTimeAsync(0);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('AutoSaveRecovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: NOW });
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  describe('when no auto-save entry exists', () => {
    it('renders nothing', async () => {
      vi.mocked(loadAutoSaveEntry).mockResolvedValue(null);
      mockStore();
      const { container } = render(<AutoSaveRecovery />);
      await flushPromises();
      expect(container.firstChild).toBeNull();
    });
  });

  describe('when auto-save entry is newer than lastCloudSave', () => {
    it('renders the recovery dialog', async () => {
      vi.mocked(loadAutoSaveEntry).mockResolvedValue(makeEntry(ONE_HOUR_AGO));
      vi.mocked(getWasmModule).mockReturnValue({} as never);
      mockStore({ lastCloudSave: new Date(NOW - 2 * 60 * 60 * 1000).toISOString() });
      render(<AutoSaveRecovery />);
      // Flush microtasks and timers for async useEffect + Promise.then chain
      await flushPromises();
      await flushPromises();
      expect(screen.getByText('Unsaved work recovered')).toBeInTheDocument();
    });
  });

  describe('when auto-save entry is older than lastCloudSave', () => {
    it('deletes the stale entry and renders nothing', async () => {
      const cloudSave = new Date(NOW - 30 * 60 * 1000).toISOString(); // 30 min ago
      vi.mocked(loadAutoSaveEntry).mockResolvedValue(makeEntry(ONE_HOUR_AGO)); // 1 hour ago
      mockStore({ lastCloudSave: cloudSave });
      const { container } = render(<AutoSaveRecovery />);
      await flushPromises();
      expect(vi.mocked(deleteAutoSaveEntry)).toHaveBeenCalledWith('proj-1');
      expect(container.firstChild).toBeNull();
    });
  });

  describe('when auto-save entry is older than 24 hours', () => {
    it('deletes the expired entry and renders nothing', async () => {
      vi.mocked(loadAutoSaveEntry).mockResolvedValue(makeEntry(TWO_DAYS_AGO));
      mockStore();
      const { container } = render(<AutoSaveRecovery />);
      await flushPromises();
      expect(vi.mocked(deleteAutoSaveEntry)).toHaveBeenCalledWith('proj-1');
      expect(container.firstChild).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // PF-587: Engine-ready guard
  // -------------------------------------------------------------------------

  describe('PF-587: engine-ready guard', () => {
    it('handleRecover does not dispatch loadScene when engine is not yet ready', async () => {
      vi.mocked(loadAutoSaveEntry).mockResolvedValue(makeEntry());
      vi.mocked(getWasmModule).mockReturnValue(null);
      const loadScene = vi.fn();
      mockStore({ loadScene });
      render(<AutoSaveRecovery />);
      await flushPromises();

      // Dialog is visible but Restore is disabled — simulating a programmatic
      // call to handleRecover by clicking the button with fireEvent would be
      // blocked by the disabled attribute. Verify deleteAutoSaveEntry was NOT
      // called (backup must not be lost before engine is ready).
      expect(loadScene).not.toHaveBeenCalled();
      expect(vi.mocked(deleteAutoSaveEntry)).not.toHaveBeenCalled();
    });

    it('starts polling for engine readiness once the dialog entry is set', async () => {
      vi.mocked(loadAutoSaveEntry).mockResolvedValue(makeEntry());
      vi.mocked(getWasmModule).mockReturnValue(null);
      mockStore();
      render(<AutoSaveRecovery />);
      // Flush the loadAutoSaveEntry promise so entry is set and poll starts
      await flushPromises();
      // Advance past one poll interval — getWasmModule should have been called
      await vi.advanceTimersByTimeAsync(210);
      // Poll should have checked for engine readiness
      expect(vi.mocked(getWasmModule)).toHaveBeenCalled();
    });

    it('sets engineReady when module becomes available during polling', async () => {
      vi.mocked(loadAutoSaveEntry).mockResolvedValue(makeEntry());
      vi.mocked(getWasmModule).mockReturnValue(null);
      mockStore();
      render(<AutoSaveRecovery />);
      await flushPromises();

      // Simulate engine becoming ready
      vi.mocked(getWasmModule).mockReturnValue({} as never);
      await vi.advanceTimersByTimeAsync(210);
      // After poll, getWasmModule returned non-null, so poll should have stopped
      expect(vi.mocked(getWasmModule)).toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // PF-587: a rejected loadScene must NOT destroy the backup
  // -------------------------------------------------------------------------

  describe('PF-587: loadScene rejection preserves the backup', () => {
    it('keeps menus that were made after the project was opened beside those of the copy', async () => {
      vi.mocked(loadAutoSaveEntry).mockResolvedValue(makeEntry());
      vi.mocked(getWasmModule).mockReturnValue({} as never);
      const loadScene = vi.fn(() => false);
      mockStore({ loadScene, setSceneName: vi.fn() });
      render(<AutoSaveRecovery />);
      await flushPromises();
      await flushPromises();
      useUIBuilderStore.getState().createScreen('Made since');
      fireEvent.click(screen.getByRole('button', { name: /restore/i }));
      useUIBuilderStore.getState().loadScreens(null);
      expect(loadScene).toHaveBeenCalledWith('{"entities":[]}', { rejectionStrandsEditor: false, projectSet: 'both' });
    });

    it('keeps the auto-save entry and shows an error when loadScene returns false', async () => {
      vi.mocked(loadAutoSaveEntry).mockResolvedValue(makeEntry());
      vi.mocked(getWasmModule).mockReturnValue({} as never);
      const loadScene = vi.fn(() => false);
      const setSceneName = vi.fn();
      mockStore({ loadScene, setSceneName });
      render(<AutoSaveRecovery />);
      await flushPromises();
      await flushPromises();

      fireEvent.click(screen.getByRole('button', { name: /restore/i }));

      // The load was attempted but rejected — the backup and the banner must
      // survive so the user gets another chance, and the failure is surfaced.
      // `rejectionStrandsEditor: false`: a restore over the intact current scene
      // must not raise the save-locking banner (#10056).
      expect(loadScene).toHaveBeenCalledWith('{"entities":[]}', { rejectionStrandsEditor: false, projectSet: 'own' });
      expect(vi.mocked(deleteAutoSaveEntry)).not.toHaveBeenCalled();
      expect(setSceneName).not.toHaveBeenCalled();
      // No refusal recorded (engine not attached): an ordinary, self-closing toast.
      expect(vi.mocked(showError)).toHaveBeenCalledExactlyOnceWith(
        'The saved scene could not be restored. The engine is not ready yet — try again in a moment. Your backup is kept, and the current scene is unchanged.',
      );
      expect(vi.mocked(showPersistentError)).not.toHaveBeenCalled();
      expect(screen.getByText('Unsaved work recovered')).toBeInTheDocument();
    });

    // `rejectionStrandsEditor: false` sets no `sceneLoadError`, so the toast is
    // the whole report: it must name the cause the slice recorded, not guess.
    it.each([
      [{ kind: 'engine_refused', details: 'Invalid type: null, expected f32.' }, 'The engine refused it: Invalid type: null, expected f32.'],
      [{ kind: 'engine_refused', details: null }, 'The engine refused it and gave no reason.'],
      [{ kind: 'prefab_invalid' }, 'Its prefab data is invalid, or its prefabs reference each other in a loop.'],
    ])('names the cause sceneLoadRefusal() recorded after the load, in a toast that stays up (%j)', async (refusal, cause) => {
      vi.mocked(loadAutoSaveEntry).mockResolvedValue(makeEntry());
      vi.mocked(getWasmModule).mockReturnValue({} as never);
      mockStore(refusingLoad(refusal));
      render(<AutoSaveRecovery />);
      await flushPromises();
      await flushPromises();

      fireEvent.click(screen.getByRole('button', { name: /restore/i }));

      expect(vi.mocked(showPersistentError)).toHaveBeenCalledExactlyOnceWith(
        `The saved scene could not be restored. ${cause} Your backup is kept, and the current scene is unchanged.`,
        { id: 'scene-load-refused' },
      );
      expect(vi.mocked(showError)).not.toHaveBeenCalled();
      expect(vi.mocked(deleteAutoSaveEntry)).not.toHaveBeenCalled();
    });

    // #10202 review, M2: `loadScene` re-raises a dispatch the engine threw on,
    // after locking saving (#10079, #10202). `handleRecover` had no catch, so
    // the throw escaped the click handler as an uncaught error, the banner
    // stayed, and the only toast anyone could see said "try again" — the
    // wrong advice for a viewport that may be half-applied.
    describe('a thrown restore (#10202)', () => {
      /** Fires if the click handler lets the throw escape (React reports it through `window`). */
      function watchUncaughtErrors() {
        const uncaught = vi.fn();
        window.addEventListener('error', uncaught);
        return { uncaught, stop: () => window.removeEventListener('error', uncaught) };
      }

      it('keeps the backup and tells the user to reload, not to try again, when loadScene throws the engine error', async () => {
        vi.mocked(loadAutoSaveEntry).mockResolvedValue(makeEntry());
        vi.mocked(getWasmModule).mockReturnValue({} as never);
        const loadScene = vi.fn(() => { throw new EngineDispatchThrewError('load_scene', 'JsValue("serialize failed")'); });
        const setSceneName = vi.fn();
        mockStore({ loadScene, setSceneName });
        const watch = watchUncaughtErrors();
        render(<AutoSaveRecovery />);
        await flushPromises();
        await flushPromises();

        fireEvent.click(screen.getByRole('button', { name: /restore/i }));

        expect(loadScene).toHaveBeenCalledWith('{"entities":[]}', { rejectionStrandsEditor: false, projectSet: 'own' });
        // The viewport may be half-applied, so the backup is the only trustworthy copy: keep it.
        expect(vi.mocked(deleteAutoSaveEntry)).not.toHaveBeenCalled();
        expect(setSceneName).not.toHaveBeenCalled();
        expect(vi.mocked(showError)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(showError)).toHaveBeenCalledWith(expect.stringContaining(ENGINE_THREW_RELOAD_GUIDANCE));
        expect(vi.mocked(showError)).toHaveBeenCalledWith(expect.stringContaining('JsValue("serialize failed")'));
        expect(vi.mocked(showError)).not.toHaveBeenCalledWith(expect.stringContaining('try again'));
        expect(screen.getByText('Unsaved work recovered')).toBeInTheDocument();
        watch.stop();
        expect(watch.uncaught).not.toHaveBeenCalled();
      });

      // #10202 review, M3: only the typed engine throw carries a lockout; a
      // plain error out of the store set none and is reported as what it is.
      it('reports a non-engine throw as a plain failure, never as an engine error, and keeps the backup', async () => {
        vi.mocked(loadAutoSaveEntry).mockResolvedValue(makeEntry());
        vi.mocked(getWasmModule).mockReturnValue({} as never);
        const loadScene = vi.fn(() => { throw new Error('hydrate failed'); });
        mockStore({ loadScene });
        const watch = watchUncaughtErrors();
        render(<AutoSaveRecovery />);
        await flushPromises();
        await flushPromises();

        fireEvent.click(screen.getByRole('button', { name: /restore/i }));

        expect(vi.mocked(deleteAutoSaveEntry)).not.toHaveBeenCalled();
        expect(vi.mocked(showError)).toHaveBeenCalledExactlyOnceWith('The saved scene could not be restored: hydrate failed');
        expect(vi.mocked(showError)).not.toHaveBeenCalledWith(expect.stringContaining(ENGINE_THREW_RELOAD_GUIDANCE));
        expect(screen.getByText('Unsaved work recovered')).toBeInTheDocument();
        watch.stop();
        expect(watch.uncaught).not.toHaveBeenCalled();
      });
    });

    it('deletes the entry and dismisses the banner when loadScene succeeds', async () => {
      vi.mocked(loadAutoSaveEntry).mockResolvedValue(makeEntry());
      vi.mocked(getWasmModule).mockReturnValue({} as never);
      const loadScene = vi.fn(() => true);
      const setSceneName = vi.fn();
      mockStore({ loadScene, setSceneName });
      render(<AutoSaveRecovery />);
      await flushPromises();
      await flushPromises();
      await act(async () => {});
      // While it is offered, the stored copy must not be replaced by a new one.
      expect(holdRecoveryCopy).toHaveBeenCalledOnce();
      expect(releaseHold).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: /restore/i }));

      expect(releaseHold).toHaveBeenCalledOnce();
      expect(setSceneName).toHaveBeenCalledWith('Test Scene');
      expect(vi.mocked(deleteAutoSaveEntry)).toHaveBeenCalledWith('proj-1');
      expect(vi.mocked(showError)).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // PF-540: lastCloudSave populated
  // -------------------------------------------------------------------------

  describe('PF-540: lastCloudSave null behaviour', () => {
    it('shows recovery dialog when lastCloudSave is null and auto-save exists', async () => {
      vi.mocked(loadAutoSaveEntry).mockResolvedValue(makeEntry());
      vi.mocked(getWasmModule).mockReturnValue({} as never);
      mockStore({ lastCloudSave: null });
      render(<AutoSaveRecovery />);
      // Two flushes, like every other test here. `runAllTimersAsync()` used to
      // be here and returned before the entry promise and React's re-render had
      // settled, so this passed only when an earlier test had already warmed
      // the scheduler — run alone, or after an added test, it failed.
      await flushPromises();
      await flushPromises();
      // With no cloud save to compare against, the dialog should show
      expect(screen.getByText('Unsaved work recovered')).toBeInTheDocument();
    });

    it('does not show dialog when lastCloudSave is set and is newer', async () => {
      const cloudSave = new Date(NOW - 30 * 60 * 1000).toISOString(); // cloud: 30 min ago
      vi.mocked(loadAutoSaveEntry).mockResolvedValue(makeEntry(ONE_HOUR_AGO)); // auto: 1 hr ago
      mockStore({ lastCloudSave: cloudSave });
      const { container } = render(<AutoSaveRecovery />);
      await flushPromises();
      await flushPromises();
      expect(container.firstChild).toBeNull();
      // Proof the comparison ran, so the null above is not just an unsettled render.
      expect(vi.mocked(deleteAutoSaveEntry)).toHaveBeenCalledWith('proj-1');
    });
  });
});
