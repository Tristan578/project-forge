// @vitest-environment jsdom
import { getPlayerHealth } from '@/lib/gameSession/playerHealth';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockSetGet, createMockActions, type StoreState } from './eventTestUtils';

// Mock the editor store module
vi.mock('@/stores/editorStore', () => ({
  useEditorStore: {
    getState: vi.fn(),
    setState: vi.fn(),
    subscribe: vi.fn(),
  },
  firePlayTick: vi.fn(),
}));

// Mock the script-runner bridge so we can assert game events are forwarded to
// the worker (forge.game.onWin) without importing the React-hook module.
const mockScriptGameEventCallback = vi.fn();
vi.mock('@/lib/scripting/useScriptRunner', () => ({
  getScriptGameEventCallback: () => mockScriptGameEventCallback,
}));

// The diagnostics arm's only observable effect is the toast, so that is what is
// mocked: the sentence the player reads IS the deliverable of review finding #2,
// and asserting on it here is what keeps the copy under test.
//
// BOTH toast entry points are mocked, and WHICH one the arm reaches for is
// itself pinned. `showError` inherits sonner's 4s default, which cannot hold a
// message that names entities and asks for a two-step Inspector fix; and because
// the engine emits this diagnostic only on an Edit->Play transition, a
// self-dismissing copy cannot be recalled without stopping and playing again.
// A regression to the transient call has to fail here rather than ship a
// warning nobody can finish reading.
const mockShowError = vi.fn();
const mockShowPersistentError = vi.fn();
vi.mock('@/lib/toast', () => ({
  showError: (message: string) => mockShowError(message),
  showPersistentError: (message: string) => mockShowPersistentError(message),
  showSuccess: vi.fn(),
  showInfo: vi.fn(),
}));

import { useEditorStore, firePlayTick } from '@/stores/editorStore';
import { handleGameEvent, resetPlayTickSnapshot } from '../gameEvents';
import { isCharacterGrounded, getGroundedStates, clearGroundedStates } from '@/lib/scripting/groundedRegistry';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { emittedEventNames } from '@/test/utils/engineEmittedEvents';

describe('handleGameEvent', () => {
  let actions: ReturnType<typeof createMockActions>;
  let mockSetGet: ReturnType<typeof createMockSetGet>;

  beforeEach(() => {
    vi.clearAllMocks();
    actions = createMockActions();
    mockSetGet = createMockSetGet();
    vi.mocked(useEditorStore.getState).mockReturnValue({ ...actions, primaryId: null, primaryGameComponents: [], allGameComponents: {}, gameComponentAdjustments: {} } as unknown as StoreState);
  });

  it('returns false for unknown event types', () => {
    const result = handleGameEvent(
      'UNKNOWN_EVENT',
      {},
      mockSetGet.set,
      mockSetGet.get
    );
    expect(result).toBe(false);
  });

  describe('GAME_COMPONENT_CHANGED', () => {
    it('updates allGameComponents for non-selected entity', () => {
      // Entity is not the primary selected entity
      vi.mocked(useEditorStore.getState).mockReturnValue({ ...actions, primaryId: 'other-entity', primaryGameComponents: [], allGameComponents: {}, gameComponentAdjustments: {} } as unknown as StoreState);

      // The engine's `GameComponentData` is `#[serde(tag = "type", rename_all =
      // "camelCase")]`, so what arrives is FLAT — engine field names sitting beside
      // the discriminant, not nested under a key. Every fixture here is written in
      // that shape, because that is the only shape the editor ever receives.
      const payload = {
        entityId: 'entity-1',
        components: [
          { type: 'health', maxHp: 100, currentHp: 100, invincibilitySecs: 0.5, respawnOnDeath: true, respawnPoint: [0, 1, 0], despawnOnDeath: true },
          { type: 'collectible', value: 10, destroyOnCollect: true, pickupSoundAsset: null, rotateSpeed: 90 },
        ],
      };

      const result = handleGameEvent(
        'GAME_COMPONENT_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(useEditorStore.setState).toHaveBeenCalledWith({
        allGameComponents: {
          'entity-1': [
            { type: 'health', health: { maxHp: 100, currentHp: 100, invincibilitySecs: 0.5, respawnOnDeath: true, respawnPoint: [0, 1, 0], despawnOnDeath: true } },
            { type: 'collectible', collectible: { value: 10, destroyOnCollect: true, pickupSoundAsset: null, rotateSpeed: 90 } },
          ],
        },
      });
      expect(useEditorStore.setState).not.toHaveBeenCalledWith(expect.objectContaining({ primaryGameComponents: expect.anything() }));
    });

    it('updates both allGameComponents and primaryGameComponents for selected entity', () => {
      // Entity IS the primary selected entity
      vi.mocked(useEditorStore.getState).mockReturnValue({ ...actions, primaryId: 'entity-1', describedId: 'entity-1', primaryGameComponents: [], allGameComponents: {}, gameComponentAdjustments: {} } as unknown as StoreState);

      const payload = {
        entityId: 'entity-1',
        components: [
          { type: 'characterController', speed: 7, jumpHeight: 12, gravityScale: 2, canDoubleJump: true },
        ],
      };

      const result = handleGameEvent(
        'GAME_COMPONENT_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      const expected = [
        { type: 'characterController', characterController: { speed: 7, jumpHeight: 12, gravityScale: 2, canDoubleJump: true } },
      ];

      expect(result).toBe(true);
      expect(useEditorStore.setState).toHaveBeenCalledWith({
        allGameComponents: {
          'entity-1': expected,
        },
      });
      expect(useEditorStore.setState).toHaveBeenCalledWith({ primaryGameComponents: expected });
    });

    it('drops components the store cannot represent instead of storing them raw', () => {
      // A component type this build has no store shape for, a non-object element,
      // and a prototype-chain name must all vanish rather than reach the inspector
      // as a component with an `undefined` data bag.
      const payload = {
        entityId: 'entity-1',
        components: [
          { type: 'grappleHook', range: 20 },
          'not-an-object',
          { type: 'toString' },
          { speed: 5 },
          { type: 'collectible', value: 3, destroyOnCollect: false, pickupSoundAsset: 'coin.ogg', rotateSpeed: 45 },
        ],
      };

      const result = handleGameEvent(
        'GAME_COMPONENT_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(useEditorStore.setState).toHaveBeenCalledWith({
        allGameComponents: {
          'entity-1': [
            { type: 'collectible', collectible: { value: 3, destroyOnCollect: false, pickupSoundAsset: 'coin.ogg', rotateSpeed: 45 } },
          ],
        },
      });
    });

    it('warns once per unrepresentable type so a dropped component leaves a trace', () => {
      // Dropping is right — a half-parsed component crashes the inspector section
      // that renders it — but the entity still HAS the component in the engine, and
      // `attachedTypes` is derived from the same store slice, so the type also
      // reappears in the "Add" menu. Silence there is what makes it unfindable.
      // Distinct type names per case: the reporter dedupes on the raw discriminant
      // for the life of the module, which is the point of the second dispatch below.
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const payload = {
          entityId: 'entity-1',
          components: [{ type: 'wallRun', clingSecs: 2 }, { type: 'wallRun', clingSecs: 3 }],
        };

        handleGameEvent('GAME_COMPONENT_CHANGED', payload, mockSetGet.set, mockSetGet.get);
        // Twice in one payload, then again in a later event: still one warning.
        handleGameEvent('GAME_COMPONENT_CHANGED', payload, mockSetGet.set, mockSetGet.get);

        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0]![0]).toContain('"wallRun"');

        // A different type is a different mismatch and gets its own line.
        handleGameEvent(
          'GAME_COMPONENT_CHANGED',
          { entityId: 'entity-1', components: [{ type: 'grindRail' }] },
          mockSetGet.set,
          mockSetGet.get
        );
        expect(warn).toHaveBeenCalledTimes(2);
        expect(warn.mock.calls[1]![0]).toContain('"grindRail"');
      } finally {
        warn.mockRestore();
      }
    });

    it('clamps an out-of-range emitted value to the bound the engine enforces', () => {
      // `prop_f32(&props, "rotateSpeed", -100.0, 100.0)` — the engine cannot be
      // simulating 500, so the store must not claim it is.
      const payload = {
        entityId: 'entity-1',
        components: [
          { type: 'collectible', value: 1, destroyOnCollect: true, pickupSoundAsset: null, rotateSpeed: 500 },
        ],
      };

      handleGameEvent('GAME_COMPONENT_CHANGED', payload, mockSetGet.set, mockSetGet.get);

      expect(useEditorStore.setState).toHaveBeenCalledWith({
        allGameComponents: {
          'entity-1': [
            { type: 'collectible', collectible: { value: 1, destroyOnCollect: true, pickupSoundAsset: null, rotateSpeed: 100 } },
          ],
        },
      });
    });

    it('treats a missing components key as an empty list', () => {
      const result = handleGameEvent(
        'GAME_COMPONENT_CHANGED',
        { entityId: 'entity-1' },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(useEditorStore.setState).toHaveBeenCalledWith({
        allGameComponents: { 'entity-1': [] },
      });
    });

    it('merges with existing allGameComponents entries', () => {
      const existingComponents = {
        'entity-0': [{ type: 'health', health: { maxHp: 50, currentHp: 50, invincibilitySecs: 0, respawnOnDeath: false, respawnPoint: [0, 0, 0], despawnOnDeath: false } }],
      };
      vi.mocked(useEditorStore.getState).mockReturnValue({ ...actions, primaryId: null, primaryGameComponents: [], allGameComponents: existingComponents, gameComponentAdjustments: {} } as unknown as StoreState);

      const payload = {
        entityId: 'entity-1',
        components: [{ type: 'collectible', value: 25, destroyOnCollect: true, pickupSoundAsset: null, rotateSpeed: 0 }],
      };

      const result = handleGameEvent(
        'GAME_COMPONENT_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(useEditorStore.setState).toHaveBeenCalledWith({
        allGameComponents: {
          'entity-0': existingComponents['entity-0'],
          'entity-1': [
            { type: 'collectible', collectible: { value: 25, destroyOnCollect: true, pickupSoundAsset: null, rotateSpeed: 0 } },
          ],
        },
      });
    });

    it('handles empty components array', () => {
      const stale = [{ type: 'health', health: { maxHp: 100, currentHp: 100, invincibilitySecs: 0, respawnOnDeath: false, respawnPoint: [0, 0, 0], despawnOnDeath: false } }];
      vi.mocked(useEditorStore.getState).mockReturnValue({ ...actions, primaryId: 'entity-1', describedId: 'entity-1', primaryGameComponents: stale, allGameComponents: {}, gameComponentAdjustments: {} } as unknown as StoreState);

      const payload = {
        entityId: 'entity-1',
        components: [],
      };

      const result = handleGameEvent(
        'GAME_COMPONENT_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(useEditorStore.setState).toHaveBeenCalledWith({
        allGameComponents: { 'entity-1': [] },
      });
      expect(useEditorStore.setState).toHaveBeenCalledWith({ primaryGameComponents: [] });
    });

    // PF-1148: an adjustment marker is only true while the field still holds the
    // value it says was applied. Undo, a play session and a collab sync all move
    // values through the engine without the store action that clears markers, so
    // the engine's own report is where a stale one is dropped. (A scene
    // replacement drops them all when the engine accepts it; that is pinned in
    // stores/__tests__/sceneReplacementAdjustments.test.ts.)
    describe('adjustment markers', () => {
      const speedClamp = {
        component: 'movingPlatform', field: 'speed', requested: 99999, applied: 1000, reason: 'clamped',
      } as const;
      const pauseClamp = {
        component: 'movingPlatform', field: 'pauseDuration', requested: 600, applied: 60, reason: 'clamped',
      } as const;
      const emitted = (speed: number, pauseDuration: number) => ({
        entityId: 'entity-1',
        components: [{
          type: 'movingPlatform', speed, waypoints: [[0, 0, 0], [0, 3, 0]], pauseDuration, loopMode: 'pingPong',
        }],
      });
      const withMarkers = () => {
        vi.mocked(useEditorStore.getState).mockReturnValue({
          ...actions,
          primaryId: 'entity-1',
          describedId: 'entity-1',
          primaryGameComponents: [],
          allGameComponents: {},
          gameComponentAdjustments: { 'entity-1': { movingPlatform: { speed: speedClamp, pauseDuration: pauseClamp } } },
        } as unknown as StoreState);
      };

      it('drops a marker once the engine reports its field at a different value', () => {
        withMarkers();
        // The speed went back to 2 (an undo); the pause is still the capped 60.
        handleGameEvent('GAME_COMPONENT_CHANGED', emitted(2, 60), mockSetGet.set, mockSetGet.get);
        expect(useEditorStore.setState).toHaveBeenCalledWith(expect.objectContaining({
          gameComponentAdjustments: { 'entity-1': { movingPlatform: { pauseDuration: pauseClamp } } },
        }));
      });

      it('drops every marker of a component the engine no longer reports', () => {
        withMarkers();
        handleGameEvent('GAME_COMPONENT_CHANGED', { entityId: 'entity-1', components: [] }, mockSetGet.set, mockSetGet.get);
        expect(useEditorStore.setState).toHaveBeenCalledWith(expect.objectContaining({
          gameComponentAdjustments: {},
        }));
      });

      it('leaves the markers alone when the engine echoes the applied values', () => {
        withMarkers();
        handleGameEvent('GAME_COMPONENT_CHANGED', emitted(1000, 60), mockSetGet.set, mockSetGet.get);
        const written = vi.mocked(useEditorStore.setState).mock.calls.find(([value]) => typeof value === 'object' && value !== null && 'allGameComponents' in value)?.[0] as unknown as Record<string, unknown>;
        // Not rewritten at all: an unchanged map is not a state change.
        expect(Object.keys(written).sort()).toEqual(['allGameComponents']);
      });

      describe('a route marker', () => {
        // The 64 points a 300-point request was cut to, at fractional
        // coordinates so the engine's f32 echo is a different double.
        const kept = Array.from({ length: 64 }, (_, i) => [i + 0.1, 0.2, 0.3]);
        const routeCut = {
          component: 'movingPlatform', field: 'waypoints', requested: 300, applied: 64, reason: 'truncated',
          unit: 'points', appliedPoints: kept,
        } as const;
        const withRouteMarker = () => {
          vi.mocked(useEditorStore.getState).mockReturnValue({
            ...actions,
            primaryId: 'entity-1',
            describedId: 'entity-1',
            primaryGameComponents: [],
            allGameComponents: {},
            gameComponentAdjustments: { 'entity-1': { movingPlatform: { speed: speedClamp, waypoints: routeCut } } },
          } as unknown as StoreState);
        };
        const emittedRoute = (waypoints: number[][]) => ({
          entityId: 'entity-1',
          components: [{ type: 'movingPlatform', speed: 1000, waypoints, pauseDuration: 0.5, loopMode: 'pingPong' }],
        });

        it('is dropped when the engine reports a different route with the same number of points', () => {
          withRouteMarker();
          // An undo or a collab sync put back another 64-point
          // route. The count alone cannot tell the two apart; the points can.
          const other = kept.map(([x]) => [x, 9, 0]);
          handleGameEvent('GAME_COMPONENT_CHANGED', emittedRoute(other), mockSetGet.set, mockSetGet.get);
          expect(useEditorStore.setState).toHaveBeenCalledWith(expect.objectContaining({
            gameComponentAdjustments: { 'entity-1': { movingPlatform: { speed: speedClamp } } },
          }));
        });

        it('is kept while the engine echoes the route it describes, at f32 precision', () => {
          withRouteMarker();
          const echoed = kept.map((point) => point.map(Math.fround));
          handleGameEvent('GAME_COMPONENT_CHANGED', emittedRoute(echoed), mockSetGet.set, mockSetGet.get);
          const written = vi.mocked(useEditorStore.setState).mock.calls.find(([value]) => typeof value === 'object' && value !== null && 'allGameComponents' in value)?.[0] as unknown as Record<string, unknown>;
          expect(Object.keys(written).sort()).toEqual(['allGameComponents']);
        });
      });
    });
  });

  describe('GAME_CAMERA_CHANGED', () => {
    // The engine answers in the same flat wire vocabulary `set_game_camera`
    // accepts (`offset`, `damping`, `eyeHeight`, `zOffset`, `height`, `radius`),
    // with camelCase mode names. These assertions used to pass the raw payload
    // straight through and asserted PascalCase modes like `ThirdPerson` — a
    // spelling no engine variant has ever had — because the handler cast the
    // string into the union instead of parsing it.
    it('translates a thirdPersonFollow payload into the authoring vocabulary', () => {
      const result = handleGameEvent(
        'GAME_CAMERA_CHANGED',
        { entityId: 'cam-1', mode: 'thirdPersonFollow', targetEntity: 'player-entity', offset: [1.5, 3, -8], damping: 0.9 },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setEntityGameCamera).toHaveBeenCalledWith('cam-1', {
        mode: 'thirdPersonFollow',
        targetEntity: 'player-entity',
        followHeight: 3,
        followDistance: 8,
        // All three components of `offset`, including the sideways one no control
        // edits: what the engine reports has to come back in full, or the next
        // command the user sends rebuilds the vector without it (PF-1125).
        followOffsetX: 1.5,
        followSmoothing: 0.9,
      });
    });

    it('handles firstPerson with a null target', () => {
      const result = handleGameEvent(
        'GAME_CAMERA_CHANGED',
        { entityId: 'cam-2', mode: 'firstPerson', targetEntity: null, eyeHeight: 1.7, mouseSensitivity: 0.2 },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setEntityGameCamera).toHaveBeenCalledWith('cam-2', {
        mode: 'firstPerson',
        targetEntity: null,
        firstPersonHeight: 1.7,
        firstPersonMouseSensitivity: 0.2,
      });
    });

    it.each([
      ['a missing entityId', { mode: 'fixed', targetEntity: null }],
      ['an empty entityId', { entityId: '', mode: 'fixed', targetEntity: null }],
      ['a non-string entityId', { entityId: 7, mode: 'fixed', targetEntity: null }],
    ])('ignores a camera event with %s', (_label, payload) => {
      // The id becomes a KEY in `allGameCameras`. Storing under "undefined"
      // (or "") would put the camera where no `primaryId` can ever match it:
      // the inspector reads null while the store holds a camera for a phantom
      // entity. `castPayload` asserts without checking, so this is the check.
      const result = handleGameEvent('GAME_CAMERA_CHANGED', payload, mockSetGet.set, mockSetGet.get);

      expect(result).toBe(true);
      expect(actions.setEntityGameCamera).not.toHaveBeenCalled();
    });

    it('converts empty string targetEntity to null', () => {
      const result = handleGameEvent(
        'GAME_CAMERA_CHANGED',
        { entityId: 'cam-3', mode: 'fixed', targetEntity: '' },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setEntityGameCamera).toHaveBeenCalledWith('cam-3', {
        mode: 'fixed',
        targetEntity: null,
      });
    });

    it('handles all six camera modes', () => {
      const modes = ['thirdPersonFollow', 'firstPerson', 'sideScroller', 'topDown', 'fixed', 'orbital'];

      for (const mode of modes) {
        vi.clearAllMocks();
        vi.mocked(useEditorStore.getState).mockReturnValue({ ...actions, primaryId: null, primaryGameComponents: [], allGameComponents: {}, gameComponentAdjustments: {} } as unknown as StoreState);

        const result = handleGameEvent(
          'GAME_CAMERA_CHANGED',
          { entityId: 'cam-mode-test', mode, targetEntity: null },
          mockSetGet.set,
          mockSetGet.get
        );

        expect(result).toBe(true);
        expect(actions.setEntityGameCamera).toHaveBeenCalledWith('cam-mode-test', { mode, targetEntity: null });
      }
    });

    it('ignores an unrecognized mode rather than clearing the camera', () => {
      const result = handleGameEvent(
        'GAME_CAMERA_CHANGED',
        { entityId: 'cam-4', mode: 'ThirdPerson', targetEntity: null },
        mockSetGet.set,
        mockSetGet.get
      );

      // Handled (the event is ours) but not applied — a mode the store cannot
      // represent must not be cast into the union, and must not be read as a
      // request to delete the entity's camera.
      expect(result).toBe(true);
      expect(actions.setEntityGameCamera).not.toHaveBeenCalled();
    });
  });

  describe('GAME_CAMERA_REMOVED', () => {
    it('clears the camera of that entity', () => {
      expect(handleGameEvent('GAME_CAMERA_REMOVED', { entityId: 'cam-1' }, mockSetGet.set, mockSetGet.get)).toBe(true);
      expect(actions.setEntityGameCamera).toHaveBeenCalledWith('cam-1', null);
    });

    it.each([[{}], [{ entityId: '' }], [{ entityId: 7 }]])('ignores %j', (payload) => {
      expect(handleGameEvent('GAME_CAMERA_REMOVED', payload, mockSetGet.set, mockSetGet.get)).toBe(true);
      expect(actions.setEntityGameCamera).not.toHaveBeenCalled();
    });
  });

  describe('ACTIVE_GAME_CAMERA_CHANGED', () => {
    it('calls setActiveGameCameraId with entity ID', () => {
      const payload = { entityId: 'cam-active-1' };

      const result = handleGameEvent(
        'ACTIVE_GAME_CAMERA_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setActiveGameCameraId).toHaveBeenCalledWith('cam-active-1');
    });

    it('handles null entityId (no active camera)', () => {
      const payload = { entityId: null };

      const result = handleGameEvent(
        'ACTIVE_GAME_CAMERA_CHANGED',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(actions.setActiveGameCameraId).toHaveBeenCalledWith(null);
    });
  });

  describe('PLAY_TICK', () => {
    it('forwards payload to firePlayTick', () => {
      const payload = {
        entities: {
          'entity-1': {
            position: [1, 2, 3] as [number, number, number],
            rotation: [0, 45, 0] as [number, number, number],
            scale: [1, 1, 1] as [number, number, number],
          },
          'entity-2': {
            position: [4, 5, 6] as [number, number, number],
            rotation: [0, 0, 90] as [number, number, number],
            scale: [2, 2, 2] as [number, number, number],
          },
        },
        entityInfos: {
          'entity-1': { name: 'Player', type: 'cube', colliderRadius: 0.5 },
          'entity-2': { name: 'Enemy', type: 'sphere', colliderRadius: 1.0 },
        },
        inputState: {
          pressed: { move_forward: true, jump: false },
          justPressed: { jump: true },
          justReleased: {},
          axes: { move_horizontal: 0.5 },
        },
      };

      const result = handleGameEvent(
        'PLAY_TICK',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(firePlayTick).toHaveBeenCalledWith(payload);
    });

    it('handles empty entities in play tick', () => {
      const payload = {
        entities: {},
        entityInfos: {},
        inputState: {
          pressed: {},
          justPressed: {},
          justReleased: {},
          axes: {},
        },
      };

      const result = handleGameEvent(
        'PLAY_TICK',
        payload,
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(firePlayTick).toHaveBeenCalledWith(payload);
    });

    it('replaces the delta snapshot, so the next delta builds on the full frame', () => {
      // A full frame is a keyframe: what it does not list no longer exists.
      // A delta that follows it must therefore merge over the full frame, not
      // over whatever deltas had accumulated before it.
      resetPlayTickSnapshot();
      const vec = (x: number): [number, number, number] => [x, x, x];
      const state = (x: number) => ({ position: vec(x), rotation: vec(0), scale: vec(1) });
      const inputState = { pressed: {}, justPressed: {}, justReleased: {}, axes: {} };

      handleGameEvent('PLAY_TICK_DELTA', {
        changedEntities: { a: state(1), b: state(2) },
        changedEntityInfos: { a: { name: 'A', type: 'cube', colliderRadius: 0.5 }, b: { name: 'B', type: 'cube', colliderRadius: 0.5 } },
        removedEntityIds: [],
        inputState,
      }, mockSetGet.set, mockSetGet.get);
      handleGameEvent('PLAY_TICK', {
        entities: { c: state(3) },
        entityInfos: { c: { name: 'C', type: 'sphere', colliderRadius: 1 } },
        inputState,
      }, mockSetGet.set, mockSetGet.get);
      handleGameEvent('PLAY_TICK_DELTA', {
        changedEntities: {},
        changedEntityInfos: {},
        removedEntityIds: [],
        inputState,
      }, mockSetGet.set, mockSetGet.get);

      expect(firePlayTick).toHaveBeenCalledTimes(3);
      expect(vi.mocked(firePlayTick).mock.calls[2][0]).toEqual({
        entities: { c: state(3) },
        entityInfos: { c: { name: 'C', type: 'sphere', colliderRadius: 1 } },
        inputState,
      });
    });
  });

  /**
   * #10375. The engine's per-frame Play system emits ONLY `PLAY_TICK_DELTA`
   * (`emit_play_tick_system`, engine/src/bridge/scripts.rs); the full-frame
   * `PLAY_TICK` emitter has no caller. Until this arm existed every Play frame
   * fell through the hub as "Unknown engine event" and was dropped: a script's
   * `onUpdate` never ran in the editor and the replay bus never saw a frame.
   *
   * The arm keeps a module-level snapshot and hands `firePlayTick` the same full
   * `{ entities, entityInfos, inputState }` shape `PLAY_TICK` carries, so
   * `useScriptRunner` and `playTickBus` did not have to learn about deltas.
   * The merge mirrors the engine's own cache: the first frame after entering
   * Play lists every entity (the cache was cleared while not in Play), later
   * frames list only what changed plus what was removed, and the engine emits
   * every frame even when nothing changed because scripts need input each frame.
   */
  describe('PLAY_TICK_DELTA', () => {
    const vec = (x: number): [number, number, number] => [x, x, x];
    const state = (x: number) => ({ position: vec(x), rotation: vec(0), scale: vec(1) });
    const info = (name: string) => ({ name, type: 'cube', colliderRadius: 0.5 });
    const input = (pressed: Record<string, boolean> = {}) => ({ pressed, justPressed: {}, justReleased: {}, axes: {} });
    const delta = (overrides: Partial<{
      changedEntities: Record<string, unknown>;
      changedEntityInfos: Record<string, unknown>;
      removedEntityIds: string[];
      inputState: unknown;
    }> = {}) => ({
      changedEntities: {},
      changedEntityInfos: {},
      removedEntityIds: [],
      inputState: input(),
      ...overrides,
    });
    const send = (payload: Record<string, unknown>) =>
      handleGameEvent('PLAY_TICK_DELTA', payload, mockSetGet.set, mockSetGet.get);
    const tickAt = (index: number) =>
      vi.mocked(firePlayTick).mock.calls[index][0] as {
        entities: Record<string, unknown>;
        entityInfos: Record<string, unknown>;
        inputState: unknown;
      };

    beforeEach(() => {
      resetPlayTickSnapshot();
    });

    it('turns the first delta of a run into a full frame', () => {
      const result = send(delta({
        changedEntities: { a: state(1), b: state(2) },
        changedEntityInfos: { a: info('A'), b: info('B') },
        inputState: input({ jump: true }),
      }));

      expect(result).toBe(true);
      expect(firePlayTick).toHaveBeenCalledTimes(1);
      expect(firePlayTick).toHaveBeenCalledWith({
        entities: { a: state(1), b: state(2) },
        entityInfos: { a: info('A'), b: info('B') },
        inputState: input({ jump: true }),
      });
    });

    it('merges a later delta over the snapshot and keeps the entities it does not mention', () => {
      send(delta({
        changedEntities: { a: state(1), b: state(2) },
        changedEntityInfos: { a: info('A'), b: info('B') },
      }));
      send(delta({ changedEntities: { a: state(5) } }));

      expect(tickAt(1)).toEqual({
        entities: { a: state(5), b: state(2) },
        entityInfos: { a: info('A'), b: info('B') },
        inputState: input(),
      });
    });

    it('fires a tick for an empty delta, carrying the unchanged snapshot', () => {
      // A static scene changes nothing from one frame to the next, and the
      // engine still emits every frame because the script runtime needs input
      // state each frame. A handler that skipped empty deltas would stall every
      // script in a scene where nothing moves.
      send(delta({ changedEntities: { a: state(1) }, changedEntityInfos: { a: info('A') } }));
      const result = send(delta({ inputState: input({ fire: true }) }));

      expect(result).toBe(true);
      expect(firePlayTick).toHaveBeenCalledTimes(2);
      expect(tickAt(1)).toEqual({
        entities: { a: state(1) },
        entityInfos: { a: info('A') },
        inputState: input({ fire: true }),
      });
    });

    it('drops the entities named in removedEntityIds from both maps', () => {
      send(delta({
        changedEntities: { a: state(1), b: state(2) },
        changedEntityInfos: { a: info('A'), b: info('B') },
      }));
      send(delta({ removedEntityIds: ['b'] }));

      expect(tickAt(1).entities).toEqual({ a: state(1) });
      expect(tickAt(1).entityInfos).toEqual({ a: info('A') });
    });

    it('merges changedEntityInfos without touching the transforms', () => {
      send(delta({
        changedEntities: { a: state(1), b: state(2) },
        changedEntityInfos: { a: info('A'), b: info('B') },
      }));
      send(delta({ changedEntityInfos: { a: { name: 'Renamed', type: 'cube', colliderRadius: 2 } } }));

      expect(tickAt(1).entities).toEqual({ a: state(1), b: state(2) });
      expect(tickAt(1).entityInfos).toEqual({
        a: { name: 'Renamed', type: 'cube', colliderRadius: 2 },
        b: info('B'),
      });
    });

    it('passes each frame its own inputState', () => {
      send(delta({ inputState: input({ jump: true }) }));
      send(delta({ inputState: input({ jump: false, left: true }) }));

      expect(tickAt(0).inputState).toEqual(input({ jump: true }));
      expect(tickAt(1).inputState).toEqual(input({ jump: false, left: true }));
    });

    it('hands each frame a fresh entities object, so a frame a subscriber kept is not rewritten', () => {
      // `publishPlayTick` caches the latest frame by reference and the
      // recorder reads frames after the fact; merging in place would silently
      // turn every kept frame into the newest one.
      send(delta({ changedEntities: { a: state(1) }, changedEntityInfos: { a: info('A') } }));
      const first = tickAt(0);
      send(delta({ changedEntities: { a: state(9) } }));

      expect(first.entities).toEqual({ a: state(1) });
      expect(tickAt(1).entities).toEqual({ a: state(9) });
    });

    it('starts over after resetPlayTickSnapshot, so a previous run cannot leak into the next', () => {
      send(delta({ changedEntities: { a: state(1) }, changedEntityInfos: { a: info('A') } }));
      resetPlayTickSnapshot();
      send(delta({ changedEntities: { b: state(2) }, changedEntityInfos: { b: info('B') } }));

      expect(tickAt(1)).toEqual({
        entities: { b: state(2) },
        entityInfos: { b: info('B') },
        inputState: input(),
      });
    });

    /**
     * A scene file keeps its entity ids, so a crafted one can name an entity
     * `__proto__`, `constructor` or `prototype`. On a `{}`-based map,
     * `entities['__proto__'] = state` is the inherited setter: it swaps the
     * map's prototype instead of adding an entry, and every later lookup
     * resolves through the hostile state (Devin security review on #10390).
     * The snapshot maps therefore have no prototype at all, and those three
     * names are ordinary own keys.
     */
    describe('hostile entity ids', () => {
      const hostile = ['__proto__', 'constructor', 'prototype'] as const;
      const sortedHostile = [...hostile].sort();
      // Computed keys, so the fixture itself carries them as OWN properties
      // (a bare `__proto__:` in a literal would set the fixture's prototype).
      const withHostileIds = <T>(make: (i: number) => T): Record<string, T> =>
        Object.fromEntries(hostile.map((id, i) => [id, make(i + 1)]));
      const ownValue = (map: Record<string, unknown>, key: string): unknown =>
        Object.getOwnPropertyDescriptor(map, key)?.value;

      it('keeps them as own keys of a prototype-less map across a delta merge', () => {
        const objectPrototypeBefore = Object.getOwnPropertyNames(Object.prototype).sort();
        send(delta({
          changedEntities: withHostileIds(state),
          changedEntityInfos: withHostileIds((i) => info(`E${i}`)),
        }));
        // A second, empty frame exercises the copy path as well.
        send(delta({}));

        const tick = tickAt(1);
        expect(Object.keys(tick.entities).sort()).toEqual(sortedHostile);
        expect(Object.keys(tick.entityInfos).sort()).toEqual(sortedHostile);
        expect(ownValue(tick.entities, '__proto__')).toEqual(state(1));
        expect(ownValue(tick.entityInfos, '__proto__')).toEqual(info('E1'));
        expect(Object.getPrototypeOf(tick.entities)).toBeNull();
        expect(Object.getPrototypeOf(tick.entityInfos)).toBeNull();
        expect(Object.getOwnPropertyNames(Object.prototype).sort()).toEqual(objectPrototypeBefore);
        expect(({} as { position?: unknown }).position).toBeUndefined();
      });

      it('removes a hostile id like any other', () => {
        send(delta({
          changedEntities: withHostileIds(state),
          changedEntityInfos: withHostileIds((i) => info(`E${i}`)),
        }));
        send(delta({ removedEntityIds: ['__proto__'] }));

        expect(Object.keys(tickAt(1).entities).sort()).toEqual(['constructor', 'prototype']);
        expect(Object.keys(tickAt(1).entityInfos).sort()).toEqual(['constructor', 'prototype']);
        expect(Object.getPrototypeOf(tickAt(1).entities)).toBeNull();
      });

      it('survives a PLAY_TICK keyframe that carries them', () => {
        handleGameEvent(
          'PLAY_TICK',
          { entities: withHostileIds(state), entityInfos: withHostileIds((i) => info(`E${i}`)), inputState: input() },
          mockSetGet.set,
          mockSetGet.get
        );
        send(delta({ changedEntities: withHostileIds(() => state(9)) }));

        const tick = tickAt(1);
        expect(Object.keys(tick.entities).sort()).toEqual(sortedHostile);
        expect(ownValue(tick.entities, '__proto__')).toEqual(state(9));
        expect(Object.getPrototypeOf(tick.entities)).toBeNull();
      });
    });
  });

  describe('GAME_EVENT', () => {
    it('flips the win flag and forwards game_win to the script worker', () => {
      const setGameWon = vi.fn();
      vi.mocked(useEditorStore.getState).mockReturnValue({ ...actions, setGameWon } as unknown as StoreState);

      const payload = { eventName: 'game_win', sourceEntityId: 'goal-1', targetEntityId: 'player-1' };

      const result = handleGameEvent('GAME_EVENT', payload, mockSetGet.set, mockSetGet.get);

      expect(result).toBe(true);
      expect(setGameWon).toHaveBeenCalledWith(true);
      // Win event must reach the script worker so forge.game.onWin handlers fire.
      expect(mockScriptGameEventCallback).toHaveBeenCalledWith(payload);
    });

    it('forwards non-win game events without flipping the win flag', () => {
      const setGameWon = vi.fn();
      vi.mocked(useEditorStore.getState).mockReturnValue({ ...actions, setGameWon } as unknown as StoreState);

      const payload = { eventName: 'collectible_collected', sourceEntityId: 'coin-1', targetEntityId: 'player-1' };

      const result = handleGameEvent('GAME_EVENT', payload, mockSetGet.set, mockSetGet.get);

      expect(result).toBe(true);
      expect(setGameWon).not.toHaveBeenCalled();
      expect(mockScriptGameEventCallback).toHaveBeenCalledWith(payload);
    });
  });

  it('keeps the health of the player for the screens of the game, and forgets it when the game ends', () => {
    const report = (payload: object) => handleGameEvent('PLAYER_HEALTH_CHANGED', payload as never, mockSetGet.set, mockSetGet.get);
    expect(report({ current: 7.2, max: 10 })).toBe(true);
    expect(getPlayerHealth()).toEqual({ current: 8, max: 10 });
    report({ current: 0.25, max: 1 });
    expect(getPlayerHealth()).toEqual({ current: 0.3, max: 1 });
    report({ current: null, max: null });
    expect(getPlayerHealth()).toBeNull();
  });

  /**
   * PF-1214. Rapier decides `grounded` inside the character sweep and nothing
   * on this side can see it, so the bridge emits the changes and this handler
   * is the only thing that writes them into the script-visible mirror.
   */
  describe('CHARACTER_GROUNDED_CHANGED', () => {
    beforeEach(() => {
      clearGroundedStates();
    });

    it('records a ground contact for the script sandbox', () => {
      const result = handleGameEvent(
        'CHARACTER_GROUNDED_CHANGED',
        { entityId: 'player-1', grounded: true },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(isCharacterGrounded('player-1')).toBe(true);
    });

    it('records leaving the ground', () => {
      handleGameEvent('CHARACTER_GROUNDED_CHANGED', { entityId: 'player-1', grounded: true }, mockSetGet.set, mockSetGet.get);
      handleGameEvent('CHARACTER_GROUNDED_CHANGED', { entityId: 'player-1', grounded: false }, mockSetGet.set, mockSetGet.get);

      expect(isCharacterGrounded('player-1')).toBe(false);
    });

    /**
     * The id is a KEY in the mirror. `castPayload` is an unchecked assertion,
     * so an absent id would file the contact under the string "undefined" and
     * a script asking about the real player would never see it.
     */
    it('ignores a payload with no usable entity id', () => {
      const result = handleGameEvent(
        'CHARACTER_GROUNDED_CHANGED',
        { grounded: true },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(isCharacterGrounded('undefined')).toBe(false);
      expect(getGroundedStates()).toEqual({});
    });

    it('ignores an empty entity id', () => {
      handleGameEvent('CHARACTER_GROUNDED_CHANGED', { entityId: '', grounded: true }, mockSetGet.set, mockSetGet.get);
      expect(getGroundedStates()).toEqual({});
    });

    /**
     * Anything that is not literally `true` means "not standing on something".
     * A truthy-but-not-boolean value from a mismatched engine build must not
     * read as ground.
     */
    it('treats a non-boolean grounded field as airborne', () => {
      handleGameEvent(
        'CHARACTER_GROUNDED_CHANGED',
        { entityId: 'player-1', grounded: 'yes' },
        mockSetGet.set,
        mockSetGet.get
      );
      expect(isCharacterGrounded('player-1')).toBe(false);
    });
  });

  /**
   * PF-1214, review finding #2. A character that entered Play with no collider
   * is never CONSIDERED by the attach query — it is not rejected, so there is no
   * error, no failed command and no CHARACTER_GROUNDED_CHANGED to tell it apart
   * from a working character. Before this arm the only trace was a
   * `tracing::warn!` in the WASM console, which no player reads.
   */
  describe('CHARACTER_CONTROLLER_DIAGNOSTICS', () => {
    const withScene = (nodes: Record<string, { entityId: string; name: string }>) => {
      vi.mocked(useEditorStore.getState).mockReturnValue({
        ...actions,
        primaryId: null,
        primaryGameComponents: [],
        allGameComponents: {},
        sceneGraph: { nodes, rootIds: Object.keys(nodes) },
      } as unknown as StoreState);
    };

    it('names the skipped characters by their scene-graph names', () => {
      withScene({ 'e-1': { entityId: 'e-1', name: 'Player' } });

      const result = handleGameEvent(
        'CHARACTER_CONTROLLER_DIAGNOSTICS',
        { skippedWithoutCollider: ['e-1'] },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(mockShowPersistentError).toHaveBeenCalledTimes(1);
      // The transient variant would put this sentence on a 4s timer.
      expect(mockShowError).not.toHaveBeenCalled();
      const message = mockShowPersistentError.mock.calls[0][0] as string;
      expect(message).toContain('Player has no physics');
      expect(message).toContain('Physics > Enabled');
      // The raw engine id is not what the player calls the entity.
      expect(message).not.toContain('e-1');
    });

    it('says nothing when every character got its controller', () => {
      // The engine writes the resource on EVERY 3D Edit->Play transition, so an
      // empty list is the emission that says a broken scene was repaired. A
      // toast for it would fire on every play of every healthy game.
      withScene({});

      const result = handleGameEvent(
        'CHARACTER_CONTROLLER_DIAGNOSTICS',
        { skippedWithoutCollider: [] },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(result).toBe(true);
      expect(mockShowPersistentError).not.toHaveBeenCalled();
    });

    it('handles the event but warns when the payload cannot be read', () => {
      withScene({});
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const result = handleGameEvent(
        'CHARACTER_CONTROLLER_DIAGNOSTICS',
        { skipped: ['e-1'] },
        mockSetGet.set,
        mockSetGet.get
      );

      // Still `true`: the name IS this handler's, so returning false would make
      // the hub report an unknown event and hide the real problem.
      expect(result).toBe(true);
      expect(mockShowPersistentError).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('CHARACTER_CONTROLLER_DIAGNOSTICS'));
      warn.mockRestore();
    });

    it('falls back to the engine id for an entity the scene graph has lost', () => {
      withScene({ 'e-1': { entityId: 'e-1', name: 'Player' } });

      handleGameEvent(
        'CHARACTER_CONTROLLER_DIAGNOSTICS',
        { skippedWithoutCollider: ['e-2'] },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(mockShowPersistentError.mock.calls[0][0]).toContain('e-2 has no physics');
    });

    it('does not take a name off the scene graph prototype', () => {
      // `nodes` is a plain object keyed by an id straight off the engine wire,
      // so a bare read of `nodes['constructor']` resolves an inherited function
      // and `.name` on it is a real string — the entity would be reported under
      // the name of a JS builtin.
      withScene({});

      handleGameEvent(
        'CHARACTER_CONTROLLER_DIAGNOSTICS',
        { skippedWithoutCollider: ['constructor'] },
        mockSetGet.set,
        mockSetGet.get
      );

      expect(mockShowPersistentError.mock.calls[0][0]).toContain('constructor has no physics');
      expect(mockShowPersistentError.mock.calls[0][0]).not.toContain('Object');
    });
  });
});

/**
 * Pins every event name this switch routes against the engine's actual emit sites.
 *
 * A `case 'X'` for a name the engine never emits is silently dead: the switch
 * returns `false`, nothing logs, and a suite can pin the phantom and pass forever
 * against a wire format that exists only in the suite. `physicsEvents.ts` shipped
 * three such arms and ten such tests (PF-1167). `CHARACTER_GROUNDED_CHANGED` is the
 * newest arm here and the whole reason a script can tell a jump from a fall, so it
 * is pinned by name as well as by the sweep (PF-1214, review finding #17).
 */
describe('gameEvents routes only names the engine emits', () => {
  const emitted = emittedEventNames();
  const source = readFileSync(path.resolve(__dirname, '../gameEvents.ts'), 'utf8');
  const routed = [...source.matchAll(/case '([A-Z0-9_]+)':/g)].map((m) => m[1]);

  it('finds the case arms, so the sweep below is not vacuous', () => {
    // A floor, not an exact count: adding an arm should not fail this. A parser
    // that silently matched nothing would.
    expect(routed.length).toBeGreaterThanOrEqual(6);
    expect(routed).toContain('CHARACTER_GROUNDED_CHANGED');
  });

  it.each(routed)('%s is emitted somewhere in the engine', (name) => {
    expect(emitted.has(name)).toBe(true);
  });
});
