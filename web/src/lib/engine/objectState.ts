/**
 * What an object has, from the engine.
 *
 * The store keeps the components of the selected object only (`primaryPhysics` and so on).
 * They can be a frame old, and the engine sends nothing when an object has no such
 * component. So a tool that is asked about an object asks the engine for that object
 * (#10647, #10661). The answer has what every command sent before it did.
 */
import type {
  AnimationClipData,
  AnimationPlaybackState,
  JointData,
  LightData,
  MaterialData,
  ParticleData,
  PhysicsData,
  ScriptData,
  ShaderEffectData,
  TransformData,
} from '@/stores/slices/types';
import { askEngine, ENGINE_ANSWER_TIMEOUT_MS } from './engineAnswers';

/** `core/object_state.rs`. A component that the object does not have is null. */
export interface ObjectState {
  entityId: string;
  found: true;
  name: string | null;
  transform: Pick<TransformData, 'position' | 'rotation' | 'scale'> | null;
  material: MaterialData | null;
  light: LightData | null;
  physics: PhysicsData | null;
  physicsEnabled: boolean;
  physics2dEnabled: boolean;
  joint: JointData | null;
  particle: ParticleData | null;
  particleEnabled: boolean;
  script: ScriptData | null;
  shader: ShaderEffectData | null;
  animation: AnimationPlaybackState | null;
  animationClip: AnimationClipData | null;
  /** Weight and speed of every clip in the blend; null without an animation. */
  animationGraph: { nodes: Array<{ clipName: string; nodeIndex: number; weight: number; speed: number; isActive: boolean }> } | null;
}

export type ObjectAnswer = ObjectState | { entityId: string; found: false };

let requests = 0;

/**
 * Ask the engine for an object.
 * @returns Null when the engine is not there or does not answer. It makes no frames while the
 *   tab is hidden, and this does not wait for the tab: an assistant works in the background.
 */
export function readObject(
  dispatch: (command: string, payload: unknown) => unknown,
  entityId: string,
): Promise<ObjectAnswer | null> {
  requests += 1;
  const requestId = `object-${requests}`;
  const answer = askEngine<ObjectAnswer>(
    () => (dispatch('get_object_state', { entityId, requestId }) as { success?: boolean } | undefined)?.success !== false,
    (type, payload) => {
      if (type !== 'OBJECT_STATE') return undefined;
      const state = payload as ObjectAnswer & { requestId?: string };
      return state.requestId === requestId ? state : undefined;
    },
  );
  let timer: ReturnType<typeof setTimeout>;
  const giveUp = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ENGINE_ANSWER_TIMEOUT_MS); });
  return Promise.race([answer, giveUp]).finally(() => clearTimeout(timer));
}
