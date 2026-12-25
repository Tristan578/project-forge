/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act, fireEvent } from '@/test/utils/componentTestUtils';
import { SceneToolbar } from '../SceneToolbar';
import { SCENE_EXPORTED_EVENT, type SceneExportedDetail } from '@/lib/engine/sceneExportWire';

const mockAssetRegistry: Record<string, { id: string; name: string }> = {};
vi.mock('@/stores/editorStore', () => ({
  getCommandDispatcher: () => null,
  useEditorStore: Object.assign(vi.fn(() => ({})), { getState: vi.fn(() => ({})) }),
}));

vi.mock('lucide-react', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('lucide-react');
  return Object.fromEntries(Object.keys(actual).map(k => [k, () => null]));
});

vi.mock('@/components/editor/ExportDialog', () => ({
  ExportDialog: () => null,
}));

vi.mock('@/components/editor/SceneBrowser', () => ({
  SceneBrowser: () => null,
}));

vi.mock('@/lib/sceneFile', () => ({
  downloadSceneFile: vi.fn(),
  openSceneFilePicker: vi.fn(),
}));

vi.mock('@/lib/toast', () => ({
  showError: vi.fn(),
  showInfo: vi.fn(),
  showPersistentError: vi.fn(),
  dismissToast: vi.fn(),
}));

// scene.FR-1 N1: the prefab-instance fold itself now happens upstream (the
// single `SCENE_EXPORTED` choke point in `transformEvents.ts`, covered in its
// own test file) — the toolbar's job is to STAGE the registry as it stands at
// request time (`stagePrefabInstancesForExport`, closing the save/concurrent-
// load race) and otherwise pass the already-folded `e.detail.json` straight
// through. Mock the registry so a test can seed and assert against it.
const mockLoadPrefabInstances = vi.fn<() => unknown[]>(() => []);
const mockStagePrefabInstancesForExport = vi.fn<(requestId: string, instances: unknown[]) => void>();
vi.mock('@/lib/prefabs/prefabStore', () => ({
  loadPrefabInstances: () => mockLoadPrefabInstances(),
  stagePrefabInstancesForExport: (requestId: string, instances: unknown[]) =>
    mockStagePrefabInstancesForExport(requestId, instances),
}));

// Mocked so the cloud-save branch is exercised without a real fetch, and so a
// test can read back the JSON the toolbar handed to the PUT.
const mockSaveSceneToCloud = vi.fn(async (..._a: unknown[]) => ({ ok: true, savedAt: '2026-01-01T00:00:00Z' }));
vi.mock('@/lib/projects/cloudSave', () => ({
  saveSceneToCloud: (...a: unknown[]) => mockSaveSceneToCloud(...a),
}));

import { useEditorStore } from '@/stores/editorStore';
import { useProjectAssets } from '@/lib/assets/projectAssets';
import { downloadSceneFile, openSceneFilePicker } from '@/lib/sceneFile';
import { showError, showInfo, showPersistentError } from '@/lib/toast';
import { EngineDispatchThrewError, ENGINE_THREW_RELOAD_GUIDANCE } from '@/lib/scenes/engineDispatchThrew';

function mockEditorStore(overrides: Record<string, unknown> = {}) {
  const state: Record<string, unknown> = {
    sceneName: 'My Scene',
    sceneModified: false,
    saveScene: vi.fn(),
    loadScene: vi.fn(),
    newScene: vi.fn(),
    // Default to an attached engine: every pre-existing test here describes a
    // loaded editor. The deferral cases opt out explicitly.
    isEngineAttached: vi.fn(() => true),
    // Why the last `newScene()` answered false (#10202 review). `null` reads
    // as the engine refusing — what every pre-existing `newScene: () => false`
    // here means; the deferral and storage cases override it.
    newSceneRefusal: vi.fn(() => null),
    sceneLoadRefusal: vi.fn(() => null),
    setSceneName: vi.fn(),
    engineMode: 'edit',
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDescription: null,
    redoDescription: null,
    projectId: null,
    cloudSaveStatus: 'idle',
    saveToCloud: vi.fn(),
    setCloudSaveStatus: vi.fn(),
    setLastCloudSave: vi.fn(),
    cloudModified: false,
    setCloudModified: vi.fn(),
    openSceneModified: false,
    setOpenSceneModified: vi.fn(),
    sceneLoadError: null,
    // A finished cloud save looks for files that are not stored.
    assetRegistry: {},
    ...overrides,
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.mocked(useEditorStore).mockImplementation((selector: any) => selector({ scenes: [], activeSceneId: null, ...state }));
  vi.mocked(useEditorStore.getState).mockReturnValue(state as never);
}

describe('SceneToolbar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadPrefabInstances.mockReturnValue([]);
    mockSaveSceneToCloud.mockResolvedValue({ ok: true, savedAt: '2026-01-01T00:00:00Z' });
  });
  afterEach(() => cleanup());

  it('renders scene name button', () => {
    mockEditorStore();
    render(<SceneToolbar />);
    expect(screen.getByText('My Scene')).toBeInTheDocument();
  });

  it('renders save, load, new, and export buttons', () => {
    mockEditorStore();
    render(<SceneToolbar />);
    expect(screen.getByRole('button', { name: /save/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /load/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /new scene/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /export/i })).toBeInTheDocument();
  });

  // The capabilities tour (#10171) highlights `[data-testid="scene-toolbar-export"]`.
  it('renders the tour\'s export target exactly once', () => {
    mockEditorStore();
    render(<SceneToolbar />);
    expect(document.querySelectorAll('[data-testid="scene-toolbar-export"]')).toHaveLength(1);
  });

  it('shows modification indicator when scene is modified', () => {
    mockEditorStore({ sceneModified: true });
    render(<SceneToolbar />);
    expect(screen.getByText('*')).toBeInTheDocument();
  });

  it.each([[null, true], ['p1', false]])('shows it for what only auto-save has kept, until a download without a project (%s)', (projectId, isSaved) => {
    const setCloudModified = vi.fn();
    const saveScene = vi.fn();
    mockEditorStore({ projectId, cloudModified: true, setCloudModified, saveScene });
    render(<SceneToolbar />);
    expect(screen.getByText('*')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: projectId ? 'Download as a file' : 'Save' }));
    act(() => {
      window.dispatchEvent(new CustomEvent(SCENE_EXPORTED_EVENT, { detail: { json: '{}', name: 'Mine', requestId: saveScene.mock.calls[0][0] } }));
    });
    expect(downloadSceneFile).toHaveBeenCalledOnce();
    expect(setCloudModified.mock.calls).toEqual(isSaved ? [[false]] : []);
  });

  describe('scene-export correlation (PF-1103)', () => {
    function emitExport(detail: SceneExportedDetail) {
      act(() => {
        window.dispatchEvent(new CustomEvent(SCENE_EXPORTED_EVENT, { detail }));
      });
    }

    /** Click Save and return the request id the toolbar handed to saveScene. */
    function clickSave(saveScene: ReturnType<typeof vi.fn>): string {
      screen.getByRole('button', { name: /save/i }).click();
      expect(saveScene).toHaveBeenCalledTimes(1);
      const requestId = saveScene.mock.calls[0][0];
      expect(typeof requestId).toBe('string');
      return requestId as string;
    }

    it('downloads only the export it asked for', () => {
      const saveScene = vi.fn();
      mockEditorStore({ saveScene });
      render(<SceneToolbar />);

      const requestId = clickSave(saveScene);

      // Someone else's export lands first — it must not be consumed, and the
      // toolbar must still be waiting for its own.
      emitExport({ json: '{"other":true}', name: 'Theirs', requestId: `${requestId}-not` });
      expect(vi.mocked(downloadSceneFile)).not.toHaveBeenCalled();

      emitExport({ json: '{"mine":true}', name: 'Mine', requestId });
      expect(vi.mocked(downloadSceneFile)).toHaveBeenCalledExactlyOnceWith('{"mine":true}', 'Mine');
    });

    it('accepts an export with no request id (engine binary predating the change)', () => {
      const saveScene = vi.fn();
      mockEditorStore({ saveScene });
      render(<SceneToolbar />);

      clickSave(saveScene);
      emitExport({ json: '{"legacy":true}', name: 'Legacy' });

      expect(vi.mocked(downloadSceneFile)).toHaveBeenCalledExactlyOnceWith('{"legacy":true}', 'Legacy');
    });

    it('ignores exports when nothing is pending', () => {
      mockEditorStore();
      render(<SceneToolbar />);

      // An autosave tick exports the scene without anyone asking the toolbar for it.
      emitExport({ json: '{"autosave":true}', name: 'Auto' });

      expect(vi.mocked(downloadSceneFile)).not.toHaveBeenCalled();
    });

    it('settles a download exactly once — a second export is not a second download', () => {
      const saveScene = vi.fn();
      mockEditorStore({ saveScene });
      render(<SceneToolbar />);

      const requestId = clickSave(saveScene);
      emitExport({ json: '{"mine":true}', name: 'Mine', requestId });
      emitExport({ json: '{"mine":true}', name: 'Mine', requestId });

      expect(vi.mocked(downloadSceneFile)).toHaveBeenCalledTimes(1);
    });
  });

  // scene.FR-1 N1: linked prefab instances must survive save/reopen. The fold
  // itself now happens upstream at the single `SCENE_EXPORTED` choke point in
  // `transformEvents.ts` (its own test file) — every consumer, this toolbar's
  // download/cloud-save included, receives ALREADY-folded JSON. What belongs to
  // the toolbar is (1) staging the registry at REQUEST time so that upstream
  // fold reflects what was active when the save was asked for, not whatever is
  // active when the answer lands (closes the concurrent-load race), and (2)
  // passing the already-folded JSON straight through without re-reading the
  // (possibly since-changed) live registry itself.
  describe('prefab-instance persistence (scene.FR-1 N1)', () => {
    function emitExport(detail: SceneExportedDetail) {
      act(() => {
        window.dispatchEvent(new CustomEvent(SCENE_EXPORTED_EVENT, { detail }));
      });
    }

    const SEEDED = [{ instanceId: 'i1', prefabId: 'p1', overrides: { name: 'kept' } }];
    // Already folded, as it would arrive from the upstream SCENE_EXPORTED fold.
    const FOLDED_SCENE = { formatVersion: 1, sceneName: 'S', entities: [] as unknown[], prefabInstances: SEEDED };

    it('stages the live registry at REQUEST time before asking for a download', () => {
      mockLoadPrefabInstances.mockReturnValue(SEEDED);
      const saveScene = vi.fn();
      mockEditorStore({ saveScene });
      render(<SceneToolbar />);

      screen.getByRole('button', { name: /save/i }).click();
      const requestId = saveScene.mock.calls[0][0] as string;

      // Staged BEFORE saveScene was even called, not after — proven by call order.
      expect(mockStagePrefabInstancesForExport).toHaveBeenCalledExactlyOnceWith(requestId, SEEDED);
      expect(mockStagePrefabInstancesForExport.mock.invocationCallOrder[0]).toBeLessThan(
        saveScene.mock.invocationCallOrder[0]
      );
    });

    it('stages the live registry at REQUEST time before asking for a cloud save', () => {
      mockLoadPrefabInstances.mockReturnValue(SEEDED);
      const saveToCloud = vi.fn();
      mockEditorStore({ projectId: 'proj_1', saveToCloud, setCloudSaveStatus: vi.fn(), setLastCloudSave: vi.fn() });
      render(<SceneToolbar />);

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }));
      });
      const requestId = saveToCloud.mock.calls[0][0] as string;

      expect(mockStagePrefabInstancesForExport).toHaveBeenCalledExactlyOnceWith(requestId, SEEDED);
      expect(mockStagePrefabInstancesForExport.mock.invocationCallOrder[0]).toBeLessThan(
        saveToCloud.mock.invocationCallOrder[0]
      );
    });

    // #10615: the engine answers with the scene from before Play, so the save itself
    // goes on, and the person is told what is in it.
    it.each([['edit', 0], ['play', 1], ['paused', 1]] as const)('says in %s mode what Ctrl+S saves (%i notice)', (engineMode, notices) => {
      const saveToCloud = vi.fn();
      mockEditorStore({ projectId: 'proj_1', engineMode, saveToCloud, setCloudSaveStatus: vi.fn(), setLastCloudSave: vi.fn() });
      render(<SceneToolbar />);
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }));
      });
      expect(saveToCloud).toHaveBeenCalledOnce();
      expect(vi.mocked(showInfo)).toHaveBeenCalledTimes(notices);
    });

    it('downloads the already-folded JSON unmodified, without re-reading the live registry', () => {
      const saveScene = vi.fn();
      mockEditorStore({ saveScene });
      render(<SceneToolbar />);

      screen.getByRole('button', { name: /save/i }).click();
      const requestId = saveScene.mock.calls[0][0] as string;
      // The live registry has since changed — proves the toolbar does not fold
      // it in again on top of what the (already-folded) export JSON carries.
      mockLoadPrefabInstances.mockReturnValue([{ instanceId: 'changed', prefabId: 'x', overrides: {} }]);

      emitExport({ json: JSON.stringify(FOLDED_SCENE), name: 'S', requestId });

      expect(vi.mocked(downloadSceneFile)).toHaveBeenCalledExactlyOnceWith(JSON.stringify(FOLDED_SCENE), 'S');
    });

    it('PUTs the already-folded JSON unmodified to the cloud', () => {
      const saveToCloud = vi.fn();
      mockEditorStore({ projectId: 'proj_1', saveToCloud, setCloudSaveStatus: vi.fn(), setLastCloudSave: vi.fn() });
      render(<SceneToolbar />);

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }));
      });
      const requestId = saveToCloud.mock.calls[0][0] as string;
      mockLoadPrefabInstances.mockReturnValue([{ instanceId: 'changed', prefabId: 'x', overrides: {} }]);

      emitExport({ json: JSON.stringify(FOLDED_SCENE), name: 'S', requestId });

      // 4th arg is the serialized music arrangement (#9854) — null here since
      // this test never seeds one, matching `serialize()`'s "null when empty".
      expect(mockSaveSceneToCloud).toHaveBeenCalledExactlyOnceWith('proj_1', 'S', JSON.stringify(FOLDED_SCENE), null);
    });

    it.each([
      ['on', { a: { id: 'a', name: 'hero.glb' } }, 'files_missing', 'Your scene is saved, but one file is not: "hero.glb". It will be missing when you reopen it.'],
      ['off', { a: { id: 'a', name: 'hero.glb' } }, 'files_missing', null],
      ['on', {}, 'saved', null],
      // The list could not be read, so the file may well be stored.
      ['unknown', { a: { id: 'a', name: 'hero.glb' } }, 'saved', null],
    ] as const)('does not say "Saved" while a file is not stored (storage %s, %o)', async (storage, registry, status, message) => {
      Object.assign(mockAssetRegistry, registry);
      useProjectAssets.setState({ storage, listRead: storage !== 'unknown' });
      const saveToCloud = vi.fn();
      const setCloudSaveStatus = vi.fn();
      const setLastCloudSave = vi.fn();
      mockEditorStore({ projectId: 'proj_1', assetRegistry: mockAssetRegistry, saveToCloud, setCloudSaveStatus, setLastCloudSave });
      render(<SceneToolbar />);
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }));
      });
      emitExport({ json: '{}', name: 'S', requestId: saveToCloud.mock.calls[0][0] as string });
      await vi.waitFor(() => expect(setCloudSaveStatus.mock.calls).toEqual([['saving'], [status]]));
      expect(setLastCloudSave).toHaveBeenCalledWith('2026-01-01T00:00:00Z');
      if (message) expect(showPersistentError).toHaveBeenCalledWith(message, { id: 'files-not-stored' });
      else expect(showPersistentError).not.toHaveBeenCalled();
      delete mockAssetRegistry.a;
    });
  });

  // Manual-vs-AI parity: the AI/MCP `load_scene`/`new_scene` handlers surface a
  // rejection; the equivalent manual toolbar controls must too, instead of
  // discarding the boolean and vanishing into a silent no-op.
  describe('surfaces load/new rejections (manual/AI parity)', () => {
    it('shows an error when a picked scene is rejected by loadScene', async () => {
      vi.mocked(openSceneFilePicker).mockResolvedValue('{"entities":[]}');
      const loadScene = vi.fn(() => false);
      mockEditorStore({ loadScene });
      render(<SceneToolbar />);

      await act(async () => {
        screen.getByRole('button', { name: /load scene/i }).click();
      });

      expect(loadScene).toHaveBeenCalledWith('{"entities":[]}', { rejectionStrandsEditor: false, projectSet: 'both' });
      // No refusal recorded (engine not attached): an ordinary, self-closing toast.
      expect(vi.mocked(showError)).toHaveBeenCalledExactlyOnceWith(
        'The scene was not loaded. The engine is not ready yet — try again in a moment. The current scene is unchanged.',
      );
      expect(vi.mocked(showPersistentError)).not.toHaveBeenCalled();
    });

    it.each([
      [{ kind: 'engine_refused', details: 'Invalid type: null, expected f32.' }, 'The engine refused it: Invalid type: null, expected f32.'],
      [{ kind: 'engine_refused', details: null }, 'The engine refused it and gave no reason.'],
      [{ kind: 'prefab_invalid' }, 'Its prefab data is invalid, or its prefabs reference each other in a loop.'],
    ])('names the cause sceneLoadRefusal() recorded after the import was refused, in a toast that stays up (%j)', async (refusal, cause) => {
      vi.mocked(openSceneFilePicker).mockResolvedValue('{"entities":[]}');
      // Stateful, as in the real slice: the refusal exists only once the load ran.
      let loaded = false;
      mockEditorStore({
        loadScene: vi.fn(() => { loaded = true; return false; }),
        sceneLoadRefusal: vi.fn(() => (loaded ? refusal : null)),
      });
      render(<SceneToolbar />);

      await act(async () => {
        screen.getByRole('button', { name: /load scene/i }).click();
      });

      expect(vi.mocked(showPersistentError)).toHaveBeenCalledExactlyOnceWith(
        `The scene was not loaded. ${cause} The current scene is unchanged.`,
        { id: 'scene-load-refused' },
      );
      expect(vi.mocked(showError)).not.toHaveBeenCalled();
    });

    it('does not show an error when a picked scene loads successfully', async () => {
      vi.mocked(openSceneFilePicker).mockResolvedValue('{"entities":[]}');
      const loadScene = vi.fn(() => true);
      mockEditorStore({ loadScene });
      render(<SceneToolbar />);

      await act(async () => {
        screen.getByRole('button', { name: /load scene/i }).click();
      });

      expect(loadScene).toHaveBeenCalledWith('{"entities":[]}', { rejectionStrandsEditor: false, projectSet: 'both' });
      expect(vi.mocked(showError)).not.toHaveBeenCalled();
    });

    it('shows an error when newScene is rejected via the New Scene button', async () => {
      const newScene = vi.fn(() => false);
      mockEditorStore({ newScene, sceneModified: false });
      render(<SceneToolbar />);

      await act(async () => {
        screen.getByRole('button', { name: /new scene/i }).click();
      });

      expect(newScene).toHaveBeenCalledTimes(1);
      expect(vi.mocked(showError)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(showError)).toHaveBeenCalledWith(
        'The engine did not accept a new scene. The current scene is unchanged.',
      );
    });

    it('shows an error when newScene is rejected via the Ctrl+Shift+N shortcut', () => {
      const newScene = vi.fn(() => false);
      mockEditorStore({ newScene });
      render(<SceneToolbar />);

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'N', ctrlKey: true, shiftKey: true }));
      });

      expect(newScene).toHaveBeenCalledTimes(1);
      expect(vi.mocked(showError)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(showError)).toHaveBeenCalledWith(
        'The engine did not accept a new scene. The current scene is unchanged.',
      );
    });

    // #10202: `loadScene`/`newScene` re-raise a dispatch the engine threw on,
    // after locking saving (#10079). Until #10202 the editor's dispatcher
    // swallowed the throw, so these callbacks never saw one; now they must
    // catch it and tell the user to reload — not claim the scene is unchanged,
    // not ask them to retry, and not let it escape as an uncaught error.
    describe('a thrown dispatch (#10202)', () => {
      /** What the real store throws when the engine call threw. */
      const engineFailure = (command: string) => () => { throw new EngineDispatchThrewError(command, 'engine unreachable'); };
      /** A failure that is NOT the engine: no lockout was set, so no toast may claim one (#10202 review, M3). */
      const storageFailure = () => { throw new DOMException('Quota exceeded', 'QuotaExceededError'); };

      it('tells the user to reload when a picked scene load throws the engine error', async () => {
        vi.mocked(openSceneFilePicker).mockResolvedValue('{"entities":[]}');
        const loadScene = vi.fn(engineFailure('load_scene'));
        mockEditorStore({ loadScene });
        render(<SceneToolbar />);

        await act(async () => {
          screen.getByRole('button', { name: /load scene/i }).click();
        });

        expect(loadScene).toHaveBeenCalledTimes(1);
        expect(vi.mocked(showError)).toHaveBeenCalledTimes(1);
        // The one reload sentence every surface imports (#10202 review, m6).
        expect(vi.mocked(showError)).toHaveBeenCalledWith(expect.stringContaining(ENGINE_THREW_RELOAD_GUIDANCE));
        expect(vi.mocked(showError)).toHaveBeenCalledWith(expect.stringContaining('engine unreachable'));
        expect(vi.mocked(showError)).not.toHaveBeenCalledWith(expect.stringContaining('try again'));
      });

      it('tells the user to reload when newScene throws the engine error via the New Scene button', async () => {
        const newScene = vi.fn(engineFailure('new_scene'));
        mockEditorStore({ newScene, sceneModified: false });
        render(<SceneToolbar />);

        await act(async () => {
          screen.getByRole('button', { name: /new scene/i }).click();
        });

        expect(newScene).toHaveBeenCalledTimes(1);
        expect(vi.mocked(showError)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(showError)).toHaveBeenCalledWith(expect.stringContaining(ENGINE_THREW_RELOAD_GUIDANCE));
        expect(vi.mocked(showError)).not.toHaveBeenCalledWith(expect.stringContaining('unchanged'));
      });

      it('tells the user to reload when newScene throws the engine error via the Ctrl+Shift+N shortcut', () => {
        const newScene = vi.fn(engineFailure('new_scene'));
        mockEditorStore({ newScene });
        render(<SceneToolbar />);

        act(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'N', ctrlKey: true, shiftKey: true }));
        });

        expect(newScene).toHaveBeenCalledTimes(1);
        expect(vi.mocked(showError)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(showError)).toHaveBeenCalledWith(expect.stringContaining(ENGINE_THREW_RELOAD_GUIDANCE));
        expect(vi.mocked(showError)).not.toHaveBeenCalledWith(expect.stringContaining('unchanged'));
      });

      // #10202 review, M3: the catches above used to claim "due to an engine
      // error … saving is locked" for ANY throw. A plain error out of the
      // store set no lockout, so it is reported with its own message — and
      // still caught, so it does not escape the event handler.
      it('reports a non-engine throw from a picked scene load as a plain failure, never as an engine error', async () => {
        vi.mocked(openSceneFilePicker).mockResolvedValue('{"entities":[]}');
        const loadScene = vi.fn(storageFailure);
        mockEditorStore({ loadScene });
        render(<SceneToolbar />);

        await act(async () => {
          screen.getByRole('button', { name: /load scene/i }).click();
        });

        expect(vi.mocked(showError)).toHaveBeenCalledExactlyOnceWith('The scene could not be opened: Quota exceeded');
        expect(vi.mocked(showError)).not.toHaveBeenCalledWith(expect.stringContaining('engine error'));
        expect(vi.mocked(showError)).not.toHaveBeenCalledWith(expect.stringContaining(ENGINE_THREW_RELOAD_GUIDANCE));
      });

      it('reports a non-engine throw from newScene as a plain failure, never as an engine error', async () => {
        const newScene = vi.fn(storageFailure);
        mockEditorStore({ newScene, sceneModified: false });
        render(<SceneToolbar />);

        await act(async () => {
          screen.getByRole('button', { name: /new scene/i }).click();
        });

        expect(vi.mocked(showError)).toHaveBeenCalledExactlyOnceWith('A new scene could not be created: Quota exceeded');
        expect(vi.mocked(showError)).not.toHaveBeenCalledWith(expect.stringContaining(ENGINE_THREW_RELOAD_GUIDANCE));
      });
    });

    // #10056: the toolbar renders as soon as the editor page does, while the
    // dispatcher is attached only once the WASM engine finishes loading — so a
    // fast click lands on a `newScene()` that returns false for "not here yet",
    // not "refused". Reporting a refusal there accuses a healthy engine.
    it('says the engine is not ready yet, not that it refused, when no dispatcher is attached', async () => {
      const newScene = vi.fn(() => false);
      mockEditorStore({ newScene, sceneModified: false, newSceneRefusal: vi.fn(() => 'engine_not_attached') });
      render(<SceneToolbar />);

      await act(async () => {
        screen.getByRole('button', { name: /new scene/i }).click();
      });

      expect(vi.mocked(showError)).toHaveBeenCalledWith(
        'The engine is not ready yet — try again in a moment. The current scene is unchanged.',
      );
    });

    it('says the engine is not ready yet for the Ctrl+Shift+N shortcut too', () => {
      const newScene = vi.fn(() => false);
      mockEditorStore({ newScene, newSceneRefusal: vi.fn(() => 'engine_not_attached') });
      render(<SceneToolbar />);

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'N', ctrlKey: true, shiftKey: true }));
      });

      expect(vi.mocked(showError)).toHaveBeenCalledWith(
        'The engine is not ready yet — try again in a moment. The current scene is unchanged.',
      );
    });

    // #10202 review, round 2: the store refuses a new scene on its own when
    // browser storage will not clear the prefab-instance registry before the
    // dispatch. The engine was never asked, so the toast must not say it
    // refused — the user would go looking at the wrong thing.
    it('names browser storage, not the engine, when the registry could not be cleared before the dispatch', async () => {
      const newScene = vi.fn(() => false);
      mockEditorStore({ newScene, sceneModified: false, newSceneRefusal: vi.fn(() => 'registry_not_cleared') });
      render(<SceneToolbar />);

      await act(async () => {
        screen.getByRole('button', { name: /new scene/i }).click();
      });

      expect(vi.mocked(showError)).toHaveBeenCalledExactlyOnceWith(
        'A new scene could not be started because the browser refused to update its local storage (the prefab-instance registry), so the engine was never asked. The current scene is unchanged.',
      );
      expect(vi.mocked(showError)).not.toHaveBeenCalledWith(expect.stringContaining('engine did not accept'));
    });

    it('does not show an error when newScene succeeds', async () => {
      const newScene = vi.fn(() => true);
      mockEditorStore({ newScene, sceneModified: false });
      render(<SceneToolbar />);

      await act(async () => {
        screen.getByRole('button', { name: /new scene/i }).click();
      });

      expect(newScene).toHaveBeenCalledTimes(1);
      expect(vi.mocked(showError)).not.toHaveBeenCalled();
    });
  });

  /**
   * #10056. The store's `saveScene`/`saveToCloud` refuse outright while a scene
   * load stands rejected, so the toolbar's job is to say WHY instead of leaving
   * a button that visibly does nothing — and, for the cloud path, to avoid
   * arming a pending-request ref for an export the store will never dispatch
   * (which would strand the indicator on 'saving' forever).
   */
  describe('save refusal after a rejected scene load (#10056)', () => {
    const sceneLoadError = { reason: 'This scene could not be opened: bad prefab data.', at: 1 };

    it('refuses the Save button and names the reason', () => {
      const saveScene = vi.fn();
      mockEditorStore({ saveScene, sceneLoadError });
      render(<SceneToolbar />);

      screen.getByRole('button', { name: /save/i }).click();

      expect(saveScene).not.toHaveBeenCalled();
      expect(vi.mocked(showError)).toHaveBeenCalledWith(expect.stringContaining('could not be opened'));
    });

    it('refuses a cloud save and never arms a pending export', () => {
      const saveToCloud = vi.fn();
      mockEditorStore({ saveToCloud, projectId: 'proj_1', sceneLoadError });
      render(<SceneToolbar />);

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }));
      });

      expect(saveToCloud).not.toHaveBeenCalled();
      expect(vi.mocked(showError)).toHaveBeenCalledWith(expect.stringContaining('left untouched'));

      // Nothing was armed, so an unrelated export landing afterwards must not
      // be mistaken for this save's answer and PUT over the project.
      act(() => {
        window.dispatchEvent(new CustomEvent(SCENE_EXPORTED_EVENT, {
          detail: { json: '{"entities":[]}', name: 'Empty' },
        }));
      });
      expect(mockSaveSceneToCloud).not.toHaveBeenCalled();
    });

    it('saves normally once no rejection stands', () => {
      const saveScene = vi.fn();
      mockEditorStore({ saveScene, sceneLoadError: null });
      render(<SceneToolbar />);

      screen.getByRole('button', { name: /save/i }).click();

      expect(saveScene).toHaveBeenCalledTimes(1);
      expect(vi.mocked(showError)).not.toHaveBeenCalled();
    });
  });
});
