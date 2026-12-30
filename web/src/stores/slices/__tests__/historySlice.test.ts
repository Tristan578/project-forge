import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createSliceStore, createMockDispatch } from './sliceTestTemplate';
import { createHistorySlice, setHistoryDispatcher, type HistorySlice } from '../historySlice';
import type { EngineMode } from '../types';
import { showError } from '@/lib/toast';

vi.mock('@/lib/toast', () => ({ showError: vi.fn() }));

describe('historySlice', () => {
  let store: ReturnType<typeof createSliceStore<HistorySlice & { sceneModified: boolean; engineMode: EngineMode }>>;
  let mockDispatch: ReturnType<typeof createMockDispatch>;

  beforeEach(() => {
    mockDispatch = createMockDispatch();
    setHistoryDispatcher(mockDispatch);
    store = createSliceStore<HistorySlice & { sceneModified: boolean; engineMode: EngineMode }>((set, get, api) => ({
      ...createHistorySlice(set, get, api),
      sceneModified: false,
      engineMode: 'edit',
    }));
  });

  afterEach(() => {
    setHistoryDispatcher(null as unknown as (command: string, payload: unknown) => void);
  });

  describe('Initial state', () => {
    it('should start with no undo/redo available', () => {
      expect(store.getState().canUndo).toBe(false);
      expect(store.getState().canRedo).toBe(false);
      expect(store.getState().undoDescription).toBeNull();
      expect(store.getState().redoDescription).toBeNull();
    });
  });

  describe('undo', () => {
    it('should dispatch undo command', () => {
      store.getState().undo();
      expect(mockDispatch).toHaveBeenCalledWith('undo', {});
    });

    it('should not dispatch without dispatcher', () => {
      setHistoryDispatcher(null as unknown as (command: string, payload: unknown) => void);
      store.getState().undo();
      // Only the beforeEach dispatcher was set; after clearing, no dispatch
      expect(mockDispatch).not.toHaveBeenCalledWith('undo', {});
    });
  });

  describe('redo', () => {
    it('should dispatch redo command', () => {
      store.getState().redo();
      expect(mockDispatch).toHaveBeenCalledWith('redo', {});
    });

    it('should not dispatch without dispatcher', () => {
      setHistoryDispatcher(null as unknown as (command: string, payload: unknown) => void);
      store.getState().redo();
      expect(mockDispatch).not.toHaveBeenCalledWith('redo', {});
    });
  });

  describe('while a game is open (#10623)', () => {
    beforeEach(() => vi.mocked(showError).mockClear());

    it.each([
      ['undo', 'play'], ['undo', 'paused'], ['redo', 'play'], ['redo', 'paused'],
    ] as const)('%s in %s does nothing, and says to stop the game first', (action, engineMode) => {
      store.setState({ engineMode });
      store.getState().setHistoryState(true, true, 'Quality Change', 'Quality Change');

      expect(store.getState()[action]()).toMatch(/^Stop the game first\./);
      expect(mockDispatch).not.toHaveBeenCalled();
      expect(store.getState().sceneModified).toBe(false);
      expect(showError).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^Stop the game first\./), { id: 'undo-during-play' });
    });

    it('undoes again after Stop, without a message', () => {
      expect(store.getState().undo()).toBeUndefined();
      expect(store.getState().redo()).toBeUndefined();
      expect(mockDispatch).toHaveBeenCalledTimes(2);
      expect(showError).not.toHaveBeenCalled();
    });
  });

  describe('setHistoryState', () => {
    it('should update all history state fields', () => {
      store.getState().setHistoryState(true, true, 'Move entity', 'Delete entity');

      expect(store.getState().canUndo).toBe(true);
      expect(store.getState().canRedo).toBe(true);
      expect(store.getState().undoDescription).toBe('Move entity');
      expect(store.getState().redoDescription).toBe('Delete entity');
    });

    it('should clear descriptions with null', () => {
      store.getState().setHistoryState(true, false, 'Move', null);

      expect(store.getState().canUndo).toBe(true);
      expect(store.getState().canRedo).toBe(false);
      expect(store.getState().undoDescription).toBe('Move');
      expect(store.getState().redoDescription).toBeNull();
    });

    it('should reset to initial state', () => {
      store.getState().setHistoryState(true, true, 'A', 'B');
      store.getState().setHistoryState(false, false, null, null);

      expect(store.getState().canUndo).toBe(false);
      expect(store.getState().canRedo).toBe(false);
      expect(store.getState().undoDescription).toBeNull();
      expect(store.getState().redoDescription).toBeNull();
    });
  });

  describe('quality history entries', () => {
    it('undoing a Quality Change marks the scene modified', () => {
      store.getState().setHistoryState(true, false, 'Quality Change', null);
      store.getState().undo();
      expect(mockDispatch).toHaveBeenCalledWith('undo', {});
      expect(store.getState().sceneModified).toBe(true);
    });

    it('redoing a Quality Change marks the scene modified', () => {
      store.getState().setHistoryState(false, true, null, 'Quality Change');
      store.getState().redo();
      expect(mockDispatch).toHaveBeenCalledWith('redo', {});
      expect(store.getState().sceneModified).toBe(true);
    });

    it('undo/redo of other entries leaves the dirty flag to their own events', () => {
      store.getState().setHistoryState(true, true, 'Move Cube', 'Move Cube');
      store.getState().undo();
      store.getState().redo();
      expect(store.getState().sceneModified).toBe(false);
    });
  });
});
