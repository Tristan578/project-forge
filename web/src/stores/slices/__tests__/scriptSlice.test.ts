import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { create } from 'zustand';
import { createMockDispatch } from './sliceTestTemplate';
import { createScriptSlice, setScriptDispatcher, type ScriptSlice } from '../scriptSlice';

/**
 * `primaryId` belongs to the selection slice. `setEntityScript` reads it to
 * decide whether the incoming script is the SELECTED entity's, so an isolated
 * store has to supply it the way `createSceneGraphSlice`'s suite does.
 */
type TestState = ScriptSlice & { primaryId: string | null; describedId: string | null };

describe('scriptSlice', () => {
  let store: ReturnType<typeof createTestStore>;
  let mockDispatch: ReturnType<typeof createMockDispatch>;

  function createTestStore() {
    return create<TestState>()((set, get, api) => ({
      ...createScriptSlice(set, get, api),
      primaryId: null,
      describedId: null,
    }));
  }

  beforeEach(() => {
    mockDispatch = createMockDispatch();
    setScriptDispatcher(mockDispatch);
    store = createTestStore();
  });

  afterEach(() => {
    setScriptDispatcher(null as unknown as (command: string, payload: unknown) => void);
  });

  describe('Initial state', () => {
    it('should start with empty scripts and logs', () => {
      expect(store.getState().primaryScript).toBeNull();
      expect(store.getState().allScripts).toEqual({});
      expect(store.getState().scriptLogs).toEqual([]);
      expect(store.getState().inputBindings).toEqual([]);
      expect(store.getState().inputPreset).toBeNull();
      expect(store.getState().inputPresetByPlayer).toEqual({});
    });
  });

  describe('setScript', () => {
    it('should add script to allScripts', () => {
      store.getState().setScript('ent-1', 'console.log("hi")', true, 'basic');

      expect(store.getState().allScripts['ent-1']).toEqual({
        source: 'console.log("hi")',
        enabled: true,
        template: 'basic',
      });
    });

    it('should dispatch set_script', () => {
      store.getState().setScript('ent-1', 'code', false);
      expect(mockDispatch).toHaveBeenCalledWith('set_script', {
        entityId: 'ent-1',
        source: 'code',
        enabled: false,
        template: undefined,
      });
    });

    it('should overwrite existing script', () => {
      store.getState().setScript('ent-1', 'v1', true);
      store.getState().setScript('ent-1', 'v2', false);

      expect(store.getState().allScripts['ent-1']).toEqual({
        source: 'v2',
        enabled: false,
        template: undefined,
      });
    });
  });

  describe('removeScript', () => {
    it('should remove script from allScripts', () => {
      store.getState().setScript('ent-1', 'code', true);
      store.getState().removeScript('ent-1');

      expect(store.getState().allScripts['ent-1']).toBeUndefined();
    });

    it('should dispatch remove_script', () => {
      store.getState().removeScript('ent-1');
      expect(mockDispatch).toHaveBeenCalledWith('remove_script', { entityId: 'ent-1' });
    });

    it('should not affect other scripts', () => {
      store.getState().setScript('ent-1', 'a', true);
      store.getState().setScript('ent-2', 'b', true);
      store.getState().removeScript('ent-1');

      expect(store.getState().allScripts['ent-2']).toEqual(expect.objectContaining({ source: 'b' }));
    });
  });

  describe('applyScriptTemplate', () => {
    it('should set script with template and enabled=true', () => {
      store.getState().applyScriptTemplate('ent-1', 'fps-controller', 'template code');

      expect(store.getState().allScripts['ent-1']).toEqual({
        source: 'template code',
        enabled: true,
        template: 'fps-controller',
      });
    });

    it('should dispatch set_script with template', () => {
      store.getState().applyScriptTemplate('ent-1', 'tpl-1', 'src');
      expect(mockDispatch).toHaveBeenCalledWith('set_script', {
        entityId: 'ent-1',
        source: 'src',
        enabled: true,
        template: 'tpl-1',
      });
    });
  });

  describe('setPrimaryScript / setEntityScript', () => {
    it('should set primaryScript', () => {
      const script = { source: 'code', enabled: true };
      store.getState().setPrimaryScript(script);
      expect(store.getState().primaryScript).toEqual(script);
    });

    it('should clear primaryScript with null', () => {
      store.getState().setPrimaryScript({ source: 'x', enabled: true });
      store.getState().setPrimaryScript(null);
      expect(store.getState().primaryScript).toBeNull();
    });

    it('setEntityScript should record the script under its entity id', () => {
      // This used to ignore `entityId` and write `primaryScript` alone, so an
      // engine-side script never reached `allScripts` — the map every consumer
      // reads, and the one `get_script` answers from.
      const script = { source: 'entity-code', enabled: false };
      store.setState({ primaryId: 'ent-1', describedId: 'ent-1' });
      store.getState().setEntityScript('ent-1', script);
      expect(store.getState().allScripts).toEqual({ 'ent-1': script });
      expect(store.getState().primaryScript).toEqual(script);
    });

    it('setEntityScript should not overwrite primaryScript for another entity', () => {
      // `primaryScript` is what the script editor panel shows. Writing it on
      // every entity's update meant a background entity's script — one arriving
      // from a generation pass, say — silently replaced the source the user was
      // editing, with the panel giving no sign the file had changed underneath.
      const selected = { source: 'the-open-file', enabled: true };
      store.setState({ primaryId: 'ent-1', describedId: 'ent-1' });
      store.getState().setEntityScript('ent-1', selected);

      store.getState().setEntityScript('ent-2', { source: 'background', enabled: true });

      expect(store.getState().primaryScript).toEqual(selected);
      expect(store.getState().allScripts['ent-2']).toEqual({
        source: 'background',
        enabled: true,
      });
    });

    it('setEntityScript clears primaryScript only for the selected entity', () => {
      store.setState({ primaryId: 'ent-1', describedId: 'ent-1' });
      store.getState().setEntityScript('ent-1', { source: 'x', enabled: true });
      store.getState().setEntityScript('ent-1', null);

      expect(store.getState().primaryScript).toBeNull();
      expect(store.getState().allScripts).toEqual({});
    });

    it('setEntityScript should keep other entities\' scripts', () => {
      const first = { source: 'first', enabled: true };
      const second = { source: 'second', enabled: false };
      store.getState().setEntityScript('ent-1', first);
      store.getState().setEntityScript('ent-2', second);
      expect(store.getState().allScripts).toEqual({ 'ent-1': first, 'ent-2': second });
    });

    it('setEntityScript with null should drop only that entity', () => {
      const kept = { source: 'kept', enabled: true };
      store.getState().setEntityScript('ent-1', kept);
      store.getState().setEntityScript('ent-2', { source: 'gone', enabled: true });
      store.getState().setEntityScript('ent-2', null);
      expect(store.getState().allScripts).toEqual({ 'ent-1': kept });
      expect(store.getState().primaryScript).toBeNull();
    });
  });

  describe('addScriptLog / clearScriptLogs', () => {
    it('should add log entries', () => {
      store.getState().addScriptLog({ entityId: 'e1', level: 'info', message: 'hello', timestamp: 1 });
      store.getState().addScriptLog({ entityId: 'e1', level: 'error', message: 'oops', timestamp: 2 });

      expect(store.getState().scriptLogs).toHaveLength(2);
      expect(store.getState().scriptLogs[0].message).toBe('hello');
    });

    it('should cap at 200 entries', () => {
      for (let i = 0; i < 210; i++) {
        store.getState().addScriptLog({ entityId: 'e1', level: 'info', message: `log-${i}`, timestamp: i });
      }

      expect(store.getState().scriptLogs).toHaveLength(200);
      // First 10 should be trimmed
      expect(store.getState().scriptLogs[0].message).toBe('log-10');
    });

    it('should clear all logs', () => {
      store.getState().addScriptLog({ entityId: 'e1', level: 'info', message: 'x', timestamp: 1 });
      store.getState().clearScriptLogs();
      expect(store.getState().scriptLogs).toEqual([]);
    });
  });

  describe('setInputBinding / removeInputBinding', () => {
    it('should add a new binding', () => {
      store.getState().setInputBinding({ actionName: 'jump', actionType: 'digital', sources: ['Space'] });
      expect(store.getState().inputBindings).toHaveLength(1);
      expect(store.getState().inputBindings[0].actionName).toBe('jump');
    });

    it('should update existing binding by actionName', () => {
      store.getState().setInputBinding({ actionName: 'jump', actionType: 'digital', sources: ['Space'] });
      store.getState().setInputBinding({ actionName: 'jump', actionType: 'digital', sources: ['W'] });

      expect(store.getState().inputBindings).toHaveLength(1);
      expect(store.getState().inputBindings[0].sources).toEqual(['W']);
    });

    it('should dispatch set_input_binding with the resolved player slot', () => {
      const binding = { actionName: 'fire', actionType: 'digital' as const, sources: ['Mouse0'] };
      store.getState().setInputBinding(binding);
      // The dispatch normalises the slot: a binding with no `player` is player 0.
      expect(mockDispatch).toHaveBeenCalledWith('set_input_binding', { ...binding, player: 0 });
    });

    it('should remove binding by actionName', () => {
      store.getState().setInputBinding({ actionName: 'jump', actionType: 'digital', sources: ['Space'] });
      store.getState().setInputBinding({ actionName: 'fire', actionType: 'digital', sources: ['Mouse0'] });
      store.getState().removeInputBinding('jump');

      expect(store.getState().inputBindings).toHaveLength(1);
      expect(store.getState().inputBindings[0].actionName).toBe('fire');
    });

    it('should dispatch remove_input_binding with the player slot', () => {
      store.getState().removeInputBinding('jump');
      expect(mockDispatch).toHaveBeenCalledWith('remove_input_binding', { actionName: 'jump', player: 0 });
    });
  });

  describe('setInputPreset / setInputBindings', () => {
    it('should set input preset', () => {
      store.getState().setInputPreset('fps');
      expect(store.getState().inputPreset).toBe('fps');
      // Slot 0's provenance also lands in the per-player map.
      expect(store.getState().inputPresetByPlayer).toEqual({ 0: 'fps' });
    });

    it('should dispatch set_input_preset with the player slot', () => {
      store.getState().setInputPreset('platformer');
      expect(mockDispatch).toHaveBeenCalledWith('set_input_preset', { preset: 'platformer', player: 0 });
    });

    it('records a non-primary slot preset without moving player 0\'s mirror', () => {
      store.getState().setInputPreset('fps', 0);
      store.getState().setInputPreset('racing', 1);

      // Player 2's preset is now represented, not discarded...
      expect(store.getState().inputPresetByPlayer).toEqual({ 0: 'fps', 1: 'racing' });
      // ...and player 1's scalar mirror is untouched by the slot-1 write.
      expect(store.getState().inputPreset).toBe('fps');
      expect(mockDispatch).toHaveBeenCalledWith('set_input_preset', { preset: 'racing', player: 1 });
    });

    it('should set bindings and preset together', () => {
      const bindings = [{ actionName: 'jump', actionType: 'digital' as const, sources: ['Space'] }];
      store.getState().setInputBindings(bindings, 'topdown');

      expect(store.getState().inputBindings).toEqual(bindings);
      expect(store.getState().inputPreset).toBe('topdown');
      // A scalar-only caller (single-player) still populates slot 0.
      expect(store.getState().inputPresetByPlayer).toEqual({ 0: 'topdown' });
    });

    it('threads a per-player preset map through setInputBindings', () => {
      const bindings = [
        { actionName: 'jump', actionType: 'digital' as const, sources: ['Space'], player: 0 },
        { actionName: 'jump', actionType: 'digital' as const, sources: ['Numpad0'], player: 1 },
      ];
      store.getState().setInputBindings(bindings, 'fps', { 0: 'fps', 1: 'platformer' });

      expect(store.getState().inputBindings).toEqual(bindings);
      expect(store.getState().inputPreset).toBe('fps');
      expect(store.getState().inputPresetByPlayer).toEqual({ 0: 'fps', 1: 'platformer' });
    });
  });

  // OP-04: two local players each get an independently editable action map.
  describe('per-player input maps (physics.FR-1.OP-04)', () => {
    it('keeps player 1 and player 2 bindings of the same action as distinct rows', () => {
      store.getState().setInputBinding({ actionName: 'attack', actionType: 'digital', sources: ['KeyF'], player: 0 });
      store.getState().setInputBinding({ actionName: 'attack', actionType: 'digital', sources: ['Numpad0'], player: 1 });

      const bindings = store.getState().inputBindings;
      expect(bindings).toHaveLength(2);
      const p1 = bindings.find((b) => b.actionName === 'attack' && (b.player ?? 0) === 0);
      const p2 = bindings.find((b) => b.actionName === 'attack' && b.player === 1);
      expect(p1?.sources).toEqual(['KeyF']);
      expect(p2?.sources).toEqual(['Numpad0']);
    });

    it('rebinding player 1 does not mutate player 2', () => {
      store.getState().setInputBinding({ actionName: 'attack', actionType: 'digital', sources: ['KeyA'], player: 0 });
      store.getState().setInputBinding({ actionName: 'attack', actionType: 'digital', sources: ['KeyB'], player: 1 });
      // Player 1 rebinds attack.
      store.getState().setInputBinding({ actionName: 'attack', actionType: 'digital', sources: ['KeyC'], player: 0 });

      const bindings = store.getState().inputBindings;
      expect(bindings).toHaveLength(2);
      expect(bindings.find((b) => (b.player ?? 0) === 0)?.sources).toEqual(['KeyC']);
      expect(bindings.find((b) => b.player === 1)?.sources).toEqual(['KeyB']);
    });

    it('removes a binding from one slot only', () => {
      store.getState().setInputBinding({ actionName: 'grab', actionType: 'digital', sources: ['KeyE'], player: 0 });
      store.getState().setInputBinding({ actionName: 'grab', actionType: 'digital', sources: ['KeyP'], player: 1 });
      store.getState().removeInputBinding('grab', 1);

      const bindings = store.getState().inputBindings;
      expect(bindings).toHaveLength(1);
      expect(bindings[0].player ?? 0).toBe(0);
      expect(bindings[0].sources).toEqual(['KeyE']);
    });

    it('dispatches the player slot for player 2 edits', () => {
      const binding = { actionName: 'jump', actionType: 'digital' as const, sources: ['KeyL'], player: 1 };
      store.getState().setInputBinding(binding);
      expect(mockDispatch).toHaveBeenCalledWith('set_input_binding', { ...binding, player: 1 });
    });
  });
});
