import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  autoSaveKey,
  saveAutoSaveEntry,
  loadAutoSaveEntry,
  deleteAutoSaveEntry,
  startAutoSave,
  holdRecoveryCopy,
  isRecoveryExportNeeded,
  isRecoverySettling,
  keepRecoveryCopy,
  recoveryProjectOpening,
  recoverySceneLoaded,
  recoverySceneReplaced,
  recoverySceneSwitched,
  AUTO_SAVE_INTERVAL_MS,
  type AutoSaveEntry,
  type AutoSaveState,
} from '../autoSave';

// ---------------------------------------------------------------------------
// Mock the IndexedDB fallback module
// ---------------------------------------------------------------------------

const mockSave = vi.fn().mockResolvedValue(true);
const mockLoad = vi.fn().mockResolvedValue(null);
const mockDelete = vi.fn().mockResolvedValue(undefined);

vi.mock('@/lib/storage/indexedDBFallback', () => ({
  saveToIndexedDB: (...args: [string, string]) => mockSave(...args),
  loadFromIndexedDB: (...args: [string]) => mockLoad(...args),
  deleteFromIndexedDB: (...args: [string]) => mockDelete(...args),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeEntry(overrides: Partial<AutoSaveEntry> = {}): AutoSaveEntry {
  return {
    sceneJson: '{"entities":[]}',
    sceneName: 'Test Scene',
    savedAt: new Date().toISOString(),
    projectId: 'proj-123',
    ...overrides,
  };
}

function makeState(overrides: Partial<AutoSaveState> = {}): AutoSaveState {
  return { projectId: 'proj-123', sceneModified: true, autoSaveEnabled: true, engineMode: 'edit', ...overrides };
}

/** States in which nothing may be exported for recovery, or written. */
const NOT_DUE: Array<[string, Partial<AutoSaveState>]> = [
  ['auto-save is off', { autoSaveEnabled: false }],
  ['no project is open', { projectId: null }],
  ['nothing has changed', { sceneModified: false }],
  ['the game is running', { engineMode: 'play' }],
  ['the game is paused', { engineMode: 'paused' }],
];

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('autoSave', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // -------------------------------------------------------------------------
  // Key generation
  // -------------------------------------------------------------------------

  describe('autoSaveKey', () => {
    it('returns the correct key format', () => {
      expect(autoSaveKey('abc-123')).toBe('forge:autosave:abc-123');
    });
  });

  // -------------------------------------------------------------------------
  // Save
  // -------------------------------------------------------------------------

  describe('saveAutoSaveEntry', () => {
    it('serializes entry and calls saveToIndexedDB', async () => {
      const entry = makeEntry();
      const result = await saveAutoSaveEntry(entry);
      expect(result).toBe(true);
      expect(mockSave).toHaveBeenCalledWith(
        'forge:autosave:proj-123',
        JSON.stringify(entry),
      );
    });

    it('returns false when IndexedDB fails', async () => {
      mockSave.mockResolvedValueOnce(false);
      const result = await saveAutoSaveEntry(makeEntry());
      expect(result).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Load
  // -------------------------------------------------------------------------

  describe('loadAutoSaveEntry', () => {
    it('returns parsed entry on success', async () => {
      const entry = makeEntry();
      mockLoad.mockResolvedValueOnce(JSON.stringify(entry));
      const result = await loadAutoSaveEntry('proj-123');
      expect(result).toEqual(entry);
    });

    it('returns null when no entry exists', async () => {
      mockLoad.mockResolvedValueOnce(null);
      const result = await loadAutoSaveEntry('proj-123');
      expect(result).toBeNull();
    });

    it('returns null for invalid JSON', async () => {
      mockLoad.mockResolvedValueOnce('not-json');
      const result = await loadAutoSaveEntry('proj-123');
      expect(result).toBeNull();
    });

    it('returns null for valid JSON missing required fields', async () => {
      mockLoad.mockResolvedValueOnce(JSON.stringify({ sceneJson: 'x' }));
      const result = await loadAutoSaveEntry('proj-123');
      expect(result).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // Delete
  // -------------------------------------------------------------------------

  describe('deleteAutoSaveEntry', () => {
    it('calls deleteFromIndexedDB with correct key', async () => {
      await deleteAutoSaveEntry('proj-123');
      expect(mockDelete).toHaveBeenCalledWith('forge:autosave:proj-123');
    });
  });

  describe('keepRecoveryCopy', () => {
    it('writes the exported scene for the open project', () => {
      keepRecoveryCopy('{"test":true}', 'My Scene', makeState(), false);
      expect(mockSave).toHaveBeenCalledTimes(1);
      expect(mockSave.mock.calls[0][0]).toBe('forge:autosave:proj-123');
      expect(JSON.parse(mockSave.mock.calls[0][1])).toMatchObject({
        sceneJson: '{"test":true}', sceneName: 'My Scene', projectId: 'proj-123',
      });
    });

    it.each(NOT_DUE)('writes nothing when %s', (_name, state) => {
      keepRecoveryCopy('{}', 'My Scene', makeState(state), false);
      expect(mockSave).not.toHaveBeenCalled();
    });
  });

  describe('opening a project', () => {
    const kept = () => mockSave.mock.calls.map((call) => (JSON.parse(call[1]) as AutoSaveEntry).sceneJson);
    const exportScene = (json: string, editorDataEdited = false, sceneModified = true) =>
      keepRecoveryCopy(json, 'My Scene', makeState({ sceneModified }), editorDataEdited);
    const exportUnedited = (json: string) => exportScene(json, false, false);

    it('keeps nothing until the project differs from how it was opened', () => {
      recoveryProjectOpening();
      exportScene('starter scene');
      recoverySceneLoaded();
      expect(isRecoverySettling()).toBe(true);
      exportUnedited('as opened');
      expect(isRecoverySettling()).toBe(false);
      exportScene('as opened');
      expect(kept()).toEqual([]);

      exportScene('edited');
      // Undone: the stored copy still has the edit, so it has to be replaced.
      exportScene('as opened');
      expect(kept()).toEqual(['edited', 'as opened']);
    });

    it('keeps UI edits made before the project had settled', () => {
      recoveryProjectOpening();
      recoverySceneLoaded();
      exportScene('opened, with a new HUD', true);
      expect(kept()).toEqual(['opened, with a new HUD']);
    });

    it('keeps edits of the scene made before the project had settled', () => {
      recoveryProjectOpening();
      recoverySceneLoaded();
      exportScene('edited at once');
      expect(kept()).toEqual(['edited at once']);
    });

    it('counts any other load as an unsaved change, once, and another scene of the project as none', () => {
      recoveryProjectOpening();
      recoverySceneLoaded();
      exportUnedited('as opened');
      expect(isRecoveryExportNeeded()).toBe(false);
      recoverySceneReplaced();
      expect(isRecoveryExportNeeded()).toBe(true);
      recoverySceneLoaded();
      exportUnedited('imported file');
      exportUnedited('imported file');
      expect(isRecoveryExportNeeded()).toBe(false);
      recoverySceneReplaced();
      recoverySceneSwitched();
      expect(isRecoveryExportNeeded()).toBe(false);
      exportUnedited('level 2');
      expect(kept()).toEqual(['imported file']);
    });

    it('does not replace a stored copy that is being offered', () => {
      const release = holdRecoveryCopy();
      exportScene('edited');
      expect(kept()).toEqual([]);
      release();
      exportScene('edited');
      expect(kept()).toEqual(['edited']);
    });
  });

  describe('startAutoSave', () => {
    it('asks for an export on each interval, until stopped', () => {
      const triggerExport = vi.fn();
      const handle = startAutoSave(() => makeState(), triggerExport, 1000);
      vi.advanceTimersByTime(3000);
      expect(triggerExport).toHaveBeenCalledTimes(3);
      handle.stop();
      vi.advanceTimersByTime(3000);
      expect(triggerExport).toHaveBeenCalledTimes(3);
    });

    it.each(NOT_DUE)('asks for nothing when %s', (_name, state) => {
      const triggerExport = vi.fn();
      const handle = startAutoSave(() => makeState(state), triggerExport, 1000);
      vi.advanceTimersByTime(3000);
      expect(triggerExport).not.toHaveBeenCalled();
      handle.stop();
    });

    it('uses default interval of 30s', () => {
      expect(AUTO_SAVE_INTERVAL_MS).toBe(30_000);
    });
  });

  // -------------------------------------------------------------------------
  // Full save/load/delete lifecycle
  // -------------------------------------------------------------------------

  describe('lifecycle', () => {
    it('save -> load -> delete cycle works end-to-end', async () => {
      const entry = makeEntry();

      // Save
      await saveAutoSaveEntry(entry);
      expect(mockSave).toHaveBeenCalledTimes(1);

      // Load (mock returns what was saved)
      mockLoad.mockResolvedValueOnce(JSON.stringify(entry));
      const loaded = await loadAutoSaveEntry('proj-123');
      expect(loaded).toEqual(entry);

      // Delete
      await deleteAutoSaveEntry('proj-123');
      expect(mockDelete).toHaveBeenCalledWith('forge:autosave:proj-123');
    });
  });
});
