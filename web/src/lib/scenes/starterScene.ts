/**
 * What a new 3D scene starts with: light and ground (#10674). The engine keeps its own
 * camera through every load. Someone who asks for a truly empty scene uses `emptySceneFile`.
 */
import { buildLightFromPartial, buildMaterialFromPartial, buildPhysicsFromPartial } from '@/lib/chat/handlers/helpers';
import { GAME_PART_INFO } from '@/lib/gameParts/gameParts';
import { emptySceneFile } from './sceneValidation';

/** Wide enough for a first game, with the top at height 0. */
const GROUND_SIZE: [number, number, number] = [20, 0.5, 20];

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

export function starterSceneFile(name: string) {
  const { physics, color } = GAME_PART_INFO.ground;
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
        materialData: buildMaterialFromPartial({ baseColor: color, perceptualRoughness: 0.9 }),
        physicsData: buildPhysicsFromPartial(physics),
        physicsEnabled: true,
      },
    ],
  };
}
