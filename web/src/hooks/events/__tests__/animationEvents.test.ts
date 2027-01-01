import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockSetGet, createMockActions, type StoreState } from './eventTestUtils';

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: {
    getState: vi.fn(),
    setState: vi.fn(),
    subscribe: vi.fn(),
  },
}));

import { useEditorStore } from '@/stores/editorStore';
import { handleAnimationEvent } from '../animationEvents';

describe('handleAnimationEvent', () => {
  let actions: ReturnType<typeof createMockActions>;
  let mockSetGet: ReturnType<typeof createMockSetGet>;

  beforeEach(() => {
    actions = createMockActions();
    mockSetGet = createMockSetGet();
    vi.mocked(useEditorStore.getState).mockReturnValue(actions as unknown as StoreState);
    vi.mocked(useEditorStore.setState).mockClear();
  });

  it('returns false for unknown event types', () => {
    expect(handleAnimationEvent('UNKNOWN', {}, mockSetGet.set, mockSetGet.get)).toBe(false);
  });

  /**
   * `ANIMATION_CLIP_CHANGED` is a clip FLATTENED next to `entityId`, so it has
   * no key left to mean "gone". The undo/redo re-report drain emits this
   * instead when a clip is removed (#9290).
   */
  describe('ANIMATION_CLIP_REMOVED', () => {
    it('clears the inspector clip for the primary entity', () => {
      actions.primaryId = 'ent-1';

      const result = handleAnimationEvent(
        'ANIMATION_CLIP_REMOVED',
        { entityId: 'ent-1' },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(useEditorStore.setState).toHaveBeenCalledWith({ primaryAnimationClip: null });
    });

    it('leaves the inspector alone for another entity', async () => {
      actions.primaryId = 'ent-1';

      const result = handleAnimationEvent(
        'ANIMATION_CLIP_REMOVED',
        { entityId: 'other' },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      // Drain the gate's microtask re-check before asserting the negative — the
      // clear is deferred, so a synchronous assertion would pass even if the
      // gate were gone.
      await Promise.resolve();
      expect(useEditorStore.setState).not.toHaveBeenCalled();
    });

    it('drops a payload with no entityId', () => {
      actions.primaryId = 'ent-1';

      expect(
        handleAnimationEvent('ANIMATION_CLIP_REMOVED', {}, mockSetGet.set, mockSetGet.get)
      ).toBe(true);
      expect(useEditorStore.setState).not.toHaveBeenCalled();
    });
  });

  it('ANIMATION_STATE_CHANGED: calls setEntityAnimation', () => {
    actions.primaryId = 'ent-1';
    const payload = { entityId: 'ent-1', playing: true, clipName: 'walk', time: 0.5 };
    const result = handleAnimationEvent('ANIMATION_STATE_CHANGED', payload as never, mockSetGet.set, mockSetGet.get);

    expect(result).toBe(true);
    expect(actions.setEntityAnimation).toHaveBeenCalledWith('ent-1', payload);
  });

  it('ANIMATION_LIST_CHANGED: calls setEntityAnimation', () => {
    actions.primaryId = 'ent-1';
    const payload = { entityId: 'ent-1', playing: false, clips: ['idle', 'walk'] };
    const result = handleAnimationEvent('ANIMATION_LIST_CHANGED', payload as never, mockSetGet.set, mockSetGet.get);

    expect(result).toBe(true);
    expect(actions.setEntityAnimation).toHaveBeenCalledWith('ent-1', payload);
  });

  it('ANIMATION_CLIP_CHANGED: sets primaryAnimationClip when entity is selected', () => {
    actions.primaryId = 'ent-1';
    const payload = { entityId: 'ent-1', duration: 5.0, keyframes: [] };
    const result = handleAnimationEvent('ANIMATION_CLIP_CHANGED', payload as never, mockSetGet.set, mockSetGet.get);

    expect(result).toBe(true);
    expect(useEditorStore.setState).toHaveBeenCalledWith({
      primaryAnimationClip: { duration: 5.0, keyframes: [] },
    });
  });

  it('ANIMATION_CLIP_CHANGED: ignores when different entity is selected', async () => {
    actions.primaryId = 'other-ent';
    const payload = { entityId: 'ent-1', duration: 5.0, keyframes: [] };
    const result = handleAnimationEvent('ANIMATION_CLIP_CHANGED', payload as never, mockSetGet.set, mockSetGet.get);

    expect(result).toBe(true);
    await Promise.resolve();
    expect(useEditorStore.setState).not.toHaveBeenCalled();
  });

  /**
   * Both clip handlers used a synchronous `primaryId ===` read while their
   * sibling handlers deferred. Selection resolves one microtask late —
   * `useEngineEvents` routes SELECTION_CHANGED through `createSelectionBatcher`,
   * which coalesces via `queueMicrotask`, while these events are handled
   * synchronously in the same tick — so on a viewport pick the synchronous read
   * saw the PREVIOUS primary and dropped the write for the entity the user had
   * just selected: a stale clip left in the inspector, which the next edit
   * writes back to the engine as a full replace (#9291).
   */
  describe('same-tick SELECTION_CHANGED race', () => {
    it('ANIMATION_CLIP_CHANGED applies once the entity becomes primary', async () => {
      actions.primaryId = 'old';
      Object.defineProperty(actions, 'describedId', { configurable: true, value: 'new' });

      handleAnimationEvent(
        'ANIMATION_CLIP_CHANGED',
        { entityId: 'new', duration: 3.0, keyframes: [] } as never,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(useEditorStore.setState).not.toHaveBeenCalled();
      actions.primaryId = 'new';
      await Promise.resolve();
      expect(useEditorStore.setState).toHaveBeenCalledWith({
        primaryAnimationClip: { duration: 3.0, keyframes: [] },
      });
    });

    // `remove_animation_clip` and "the selected entity has no clip" both arrive
    // here: the CHANGED payload is a clip, so it cannot say none.
    it('ANIMATION_CLIP_REMOVED clears once the entity becomes primary', async () => {
      actions.primaryId = 'old';
      Object.defineProperty(actions, 'describedId', { configurable: true, value: 'new' });

      handleAnimationEvent(
        'ANIMATION_CLIP_REMOVED',
        { entityId: 'new' },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(useEditorStore.setState).not.toHaveBeenCalled();
      actions.primaryId = 'new';
      await Promise.resolve();
      expect(useEditorStore.setState).toHaveBeenCalledWith({ primaryAnimationClip: null });
    });
  });

  // The emitted payload is `{ entityId, data, enabled }` — the rig is under
  // `data`, in the engine's wire shape. This test used to read a `skeleton` key
  // nothing emits and assert the DISPATCHING `setSkeleton2d`, which is the
  // echo-loop bug: a full-replace `create_skeleton2d` fired straight back at the
  // engine that had just described the rig.
  it('SKELETON2D_UPDATED: mirrors the engine rig without dispatching back', () => {
    const payload = {
      entityId: 'ent-1',
      data: {
        bones: [{ name: 'root', parentBone: null, localPosition: [1, 2, 0], localRotation: 0.5 }],
        activeSkin: 'default',
      },
      enabled: true,
    };
    const result = handleAnimationEvent('SKELETON2D_UPDATED', payload as never, mockSetGet.set, mockSetGet.get);

    expect(result).toBe(true);
    expect(actions.applySkeleton2dFromEngine).toHaveBeenCalledWith('ent-1', {
      bones: [{
        name: 'root',
        parentBone: null,
        localPosition: [1, 2],
        localRotation: 0.5,
        localScale: [1, 1],
        length: 50,
        color: [1, 1, 1, 1],
      }],
      slots: [],
      skins: {},
      activeSkin: 'default',
      ikConstraints: [],
    });
    expect(actions.setSkeleton2d).not.toHaveBeenCalled();
  });

  it('SKELETON2D_UPDATED: ignores a malformed rig rather than writing an empty one', () => {
    const result = handleAnimationEvent(
      'SKELETON2D_UPDATED',
      { entityId: 'ent-1', data: 'nonsense' } as never,
      mockSetGet.set,
      mockSetGet.get
    );

    expect(result).toBe(true);
    expect(actions.applySkeleton2dFromEngine).not.toHaveBeenCalled();
  });

  // `SKELETON2D_UPDATED` cannot carry a removal: its payload requires a rig,
  // and the handler above drops any payload it cannot parse. Before the engine
  // grew a removal event, `remove_skeleton_2d` and undo/redo left the browser
  // holding a rig the engine had dropped, and the next bone edit was authored
  // against a skeleton that no longer existed.
  it('SKELETON2D_REMOVED: drops the mirrored rig without dispatching back', () => {
    const result = handleAnimationEvent(
      'SKELETON2D_REMOVED',
      { entityId: 'ent-1' } as never,
      mockSetGet.set,
      mockSetGet.get
    );

    expect(result).toBe(true);
    expect(actions.applySkeleton2dRemovedFromEngine).toHaveBeenCalledWith('ent-1');
    // `removeSkeleton2d` dispatches `remove_skeleton_2d` — driving it from an
    // inbound event echoes the removal straight back at the engine.
    expect(actions.removeSkeleton2d).not.toHaveBeenCalled();
    expect(actions.setSkeleton2d).not.toHaveBeenCalled();
  });

  // The engine's one clip per entity, reported on every change including a
  // scene load, so a reopened project shows (and can edit) what it saved (#10498).
  it('SKELETAL_ANIMATION2D_UPDATED: mirrors the engine clip without dispatching back', () => {
    const result = handleAnimationEvent(
      'SKELETAL_ANIMATION2D_UPDATED',
      {
        entityId: 'ent-1',
        animation: {
          name: 'walk',
          duration: 2,
          looping: true,
          tracks: { root: [{ time: 0.5, position: [0, 1], rotation: null, scale: null, easing: 'easeInOut' }] },
        },
      } as never,
      mockSetGet.set,
      mockSetGet.get
    );

    expect(result).toBe(true);
    expect(actions.applySkeletalAnimation2dFromEngine).toHaveBeenCalledWith('ent-1', {
      name: 'walk',
      duration: 2,
      looping: true,
      tracks: { root: [{ time: 0.5, position: [0, 1], rotation: undefined, scale: undefined, easing: 'ease_in_out' }] },
    });
    expect(actions.setSkeletalAnimations2d).not.toHaveBeenCalled();
  });

  it('SKELETAL_ANIMATION2D_UPDATED: drops a payload that is not a clip', () => {
    const result = handleAnimationEvent(
      'SKELETAL_ANIMATION2D_UPDATED',
      { entityId: 'ent-1', animation: { name: 'walk' } } as never,
      mockSetGet.set,
      mockSetGet.get
    );

    expect(result).toBe(true);
    expect(actions.applySkeletalAnimation2dFromEngine).not.toHaveBeenCalled();
  });

  it('SKELETAL_ANIMATION2D_REMOVED: drops the mirrored clip', () => {
    const result = handleAnimationEvent(
      'SKELETAL_ANIMATION2D_REMOVED',
      { entityId: 'ent-1' } as never,
      mockSetGet.set,
      mockSetGet.get
    );

    expect(result).toBe(true);
    expect(actions.applySkeletalAnimation2dRemovedFromEngine).toHaveBeenCalledWith('ent-1');
  });

  it('SKELETAL_ANIMATION2D_PLAYING: returns true (no-op)', () => {
    const result = handleAnimationEvent('SKELETAL_ANIMATION2D_PLAYING', {}, mockSetGet.set, mockSetGet.get);
    expect(result).toBe(true);
  });

  it('SKELETON2D_SKIN_CHANGED: updates skin when skeleton exists', () => {
    actions.skeletons2d = { 'ent-1': { bones: [], activeSkin: 'default' } };
    const payload = { entityId: 'ent-1', skinName: 'warrior' };
    const result = handleAnimationEvent('SKELETON2D_SKIN_CHANGED', payload as never, mockSetGet.set, mockSetGet.get);

    expect(result).toBe(true);
    expect(actions.applySkeleton2dFromEngine).toHaveBeenCalledWith('ent-1', {
      bones: [],
      activeSkin: 'warrior',
    });
    expect(actions.setSkeleton2d).not.toHaveBeenCalled();
  });

  it('SKELETON2D_SKIN_CHANGED: ignores when no skeleton exists', () => {
    actions.skeletons2d = {};
    const payload = { entityId: 'ent-1', skinName: 'warrior' };
    const result = handleAnimationEvent('SKELETON2D_SKIN_CHANGED', payload as never, mockSetGet.set, mockSetGet.get);

    expect(result).toBe(true);
    expect(actions.applySkeleton2dFromEngine).not.toHaveBeenCalled();
  });

  it('SKELETON2D_SKIN_CHANGED: does not resolve an inherited prototype key', () => {
    // A bare `skeletons2d['__proto__']` read is truthy, and spreading it writes
    // garbage into the store under that id.
    actions.skeletons2d = {};
    const result = handleAnimationEvent(
      'SKELETON2D_SKIN_CHANGED',
      { entityId: '__proto__', skinName: 'warrior' } as never,
      mockSetGet.set,
      mockSetGet.get
    );

    expect(result).toBe(true);
    expect(actions.applySkeleton2dFromEngine).not.toHaveBeenCalled();
  });

  it('SKELETON2D_SKIN_CHANGED: ignores a non-string skin name', () => {
    actions.skeletons2d = { 'ent-1': { bones: [], activeSkin: 'default' } };
    const result = handleAnimationEvent(
      'SKELETON2D_SKIN_CHANGED',
      { entityId: 'ent-1', skinName: 42 } as never,
      mockSetGet.set,
      mockSetGet.get
    );

    expect(result).toBe(true);
    expect(actions.applySkeleton2dFromEngine).not.toHaveBeenCalled();
  });
});
