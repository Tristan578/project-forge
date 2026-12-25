/**
 * What every new 3D project and scene starts with: light and ground (#10674). The engine keeps its own
 * camera through every load. Someone who asks for a truly empty scene uses `emptySceneFile`.
 */
import { buildLightFromPartial, buildMaterialFromPartial, buildPhysicsFromPartial } from '@/lib/chat/handlers/helpers';
import { emptySceneFile } from './sceneValidation';

/** Wide enough for a first game, with the top at height 0. */
export const STARTER_GROUND_HEIGHT = 0.5;
const GROUND_SIZE: [number, number, number] = [20, STARTER_GROUND_HEIGHT, 20];
/** Linear, as the engine reads it: 0.2 already looks like middle grey. */
const GROUND_COLOR = [0.06, 0.2, 0.05, 1];

const object = (entityType: string, name: string, transform: { position: number[]; rotation?: number[]; scale?: number[] }) => ({
  // New for each scene: ids are looked up across scenes, such as by prefab links.
  entityId: crypto.randomUUID(),
  entityType,
  name,
  transform: { rotation: [0, 0, 0, 1], scale: [1, 1, 1], ...transform },
  parentId: null,
  visible: true,
  materialData: null as unknown,
  lightData: null as unknown,
  physicsData: null as unknown,
  physicsEnabled: false,
});

/** @param name Not "Untitled", which the engine gives to a scene without a name. */
export function starterSceneFile(name: string) {
  return {
    ...emptySceneFile(name, '3d'),
    entities: [
      {
        ...object('directional_light', 'Sun', {
          position: [4, 8, 4],
          // Pitch -60 degrees, then yaw 30 degrees: shadows fall to one side of an object.
          rotation: [-0.482963, 0.224144, 0.12941, 0.836516],
        }),
        lightData: buildLightFromPartial({ lightType: 'directional', intensity: 10_000, shadowsEnabled: true }),
      },
      {
        ...object('cube', 'Ground', { position: [0, -GROUND_SIZE[1] / 2, 0], scale: GROUND_SIZE }),
        materialData: buildMaterialFromPartial({ baseColor: GROUND_COLOR, perceptualRoughness: 0.9 }),
        physicsData: buildPhysicsFromPartial({ bodyType: 'fixed' }),
        physicsEnabled: true,
      },
    ],
  };
}
