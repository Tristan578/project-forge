/**
 * Everything the store says about "the selected object" (#10665).
 *
 * The `primary*` fields describe one object: the one the engine last reported as
 * selected. The engine reports the components an object HAS, one event each, and
 * nothing for those it lacks. So before the reports of a newly selected object come
 * in, every field has to forget the object before it. Without that, an object with no
 * physics showed the ticked Physics box of the last one, and ticking it did nothing.
 *
 * A new field that describes the selected object belongs in this list.
 * `selectedObject.test.tsx` fails for a `primary*` field that is missing here.
 */
import type { GameComponentData, ScriptData } from './types';

interface PerObjectRecords {
  allScripts?: Record<string, ScriptData>;
  allGameComponents?: Record<string, GameComponentData[]>;
}

function own<T>(records: Record<string, T> | undefined, id: string | null): T | null {
  return records && id !== null && Object.hasOwn(records, id) ? records[id] : null;
}

/** What is known about `entityId` before the engine has reported its components. */
export function unreportedObject(entityId: string | null, records: PerObjectRecords) {
  return {
    describedId: entityId,
    primaryTransform: null,
    primaryMaterial: null,
    primaryShaderEffect: null,
    primaryLight: null,
    primaryPhysics: null,
    physicsEnabled: false,
    primaryJoint: null,
    primaryParticle: null,
    particleEnabled: false,
    primaryAnimation: null,
    primaryAnimationClip: null,
    // Kept for every object, so these two need no report.
    primaryScript: own(records.allScripts, entityId),
    primaryGameComponents: own(records.allGameComponents, entityId),
  };
}
