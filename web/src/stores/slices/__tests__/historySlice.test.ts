import { UNDO_STEP_LIMIT_MS } from '@/lib/config/timeouts';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createSliceStore, createMockDispatch } from './sliceTestTemplate';
import { createHistorySlice, setHistoryDispatcher, type HistorySlice } from '../historySlice';

describe('historySlice', () => {
  let store: ReturnType<typeof createSliceStore<HistorySlice & { sceneModified: boolean }>>;
  let mockDispatch: ReturnType<typeof createMockDispatch>;

  beforeEach(() => {
    mockDispatch = createMockDispatch();
    setHistoryDispatcher(mockDispatch);
    store = createSliceStore<HistorySlice & { sceneModified: boolean }>((set, get, api) => ({
      ...createHistorySlice(set, get, api),
      sceneModified: false,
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

  describe('history entries without a scene-node event', () => {
    const steps = [
      'Quality Change', 'Ambient Light Change', 'Environment Change', 'Effects Change', 'Controls Change',
      '2D/3D Change', 'Scene Settings Change',
    ];

    it.each(steps)('undoing a %s marks the scene modified', (step) => {
      store.getState().setHistoryState(true, false, step, null);
      store.getState().undo();
      expect(mockDispatch).toHaveBeenCalledWith('undo', {});
      expect(store.getState().sceneModified).toBe(true);
    });

    it.each(steps)('redoing a %s marks the scene modified', (step) => {
      store.getState().setHistoryState(false, true, null, step);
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

  describe('asOneUndoStep', () => {
    const commands = () => mockDispatch.mock.calls.map(([command]) => command);

    it('puts the commands between a begin with the label and an end', async () => {
      const result = await store.getState().asOneUndoStep('Add a player', async () => {
        mockDispatch('spawn_entity', {});
        await Promise.resolve();
        mockDispatch('toggle_physics', {});
        return 7;
      });
      expect(result).toBe(7);
      expect(commands()).toEqual(['begin_undo_group', 'spawn_entity', 'toggle_physics', 'end_undo_group']);
      expect(mockDispatch).toHaveBeenCalledWith('begin_undo_group', { label: 'Add a player' });
    });

    it('ends the group when the change fails', async () => {
      await expect(store.getState().asOneUndoStep('Broken', () => { throw new Error('no'); })).rejects.toThrow('no');
      expect(commands()).toEqual(['begin_undo_group', 'end_undo_group']);
    });

    it('ends only with the last of several changes that overlap', async () => {
      const { asOneUndoStep } = store.getState();
      let finishOuter = () => {};
      const outer = asOneUndoStep('Outer', () => new Promise<void>((resolve) => { finishOuter = resolve; }));
      await asOneUndoStep('Inner', () => undefined);
      expect(commands()).toEqual(['begin_undo_group']);
      finishOuter();
      await outer;
      expect(commands()).toEqual(['begin_undo_group', 'end_undo_group']);
    });

    it('begins the next one only after the engine has seen the end of the last', async () => {
      const frames: (() => void)[] = [];
      vi.stubGlobal('requestAnimationFrame', (callback: () => void) => frames.push(callback));
      try {
        const { asOneUndoStep } = store.getState();
        await asOneUndoStep('First', () => undefined);
        const second = asOneUndoStep('Second', () => undefined);
        await Promise.resolve();
        expect(commands()).toEqual(['begin_undo_group', 'end_undo_group']);
        while (frames.length > 0) frames.shift()!();
        await second;
        expect(commands()).toEqual(['begin_undo_group', 'end_undo_group', 'begin_undo_group', 'end_undo_group']);
        while (frames.length > 0) frames.shift()!();
        await Promise.resolve();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('gives up a change that never finishes, and the next one is a step again', async () => {
      vi.useFakeTimers();
      try {
        const { asOneUndoStep } = store.getState();
        let finish = () => {};
        const stuck = asOneUndoStep('Stuck', () => new Promise<void>((resolve) => { finish = resolve; }));
        vi.advanceTimersByTime(UNDO_STEP_LIMIT_MS);
        expect(commands()).toEqual(['begin_undo_group', 'end_undo_group']);
        await asOneUndoStep('Next', () => { finish(); return stuck; });
        expect(commands()).toEqual(['begin_undo_group', 'end_undo_group', 'begin_undo_group', 'end_undo_group']);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
