/**
 * The six 2D starter games are 2D games (#10464, #9815): drawn by a 2D view,
 * moved by the 2D simulation, and possible to finish.
 *
 * `e2e/engine/templates2d.spec.ts` plays them in the real engine. This file is
 * what fails first when an edit takes a coin out of reach.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { isBuiltinSpriteId } from '@/lib/sprite/builtinSprites';
import { reachableSurfaces, type Surface } from '@/lib/game-creation/layout2d';
import { buildTemplateGameComponents, buildTemplateSceneFile } from '@/lib/templates/templateSceneFile';
import { TEMPLATE_REGISTRY, type EntitySnapshotData, type GameTemplate } from '.';

const ENTRIES = TEMPLATE_REGISTRY.filter(entry => entry.category.startsWith('2d_'));

interface SavedEntity {
  entityId: string;
  entityType: string;
  spriteData?: { texture_asset_id: string | null; custom_size: number[] };
  physicsEnabled: boolean;
  physics2dEnabled?: boolean;
  activeGameCamera?: boolean;
  gameCameraData?: { target_entity: string };
}

describe.each(ENTRIES.map(entry => [entry.id, entry] as const))('%s', (_id, entry) => {
  let template: GameTemplate;
  let scene: { camera2d?: { zoom: number }; entities: SavedEntity[] };
  beforeAll(async () => {
    template = await entry.load();
    const file = buildTemplateSceneFile(template);
    expect(file.skippedEntityIds).toEqual([]);
    scene = JSON.parse(file.sceneJson);
  });

  it('is made of sprites with 2D bodies, and has nothing of a 3D scene', () => {
    for (const entity of scene.entities) {
      expect(entity.entityType, entity.entityId).toBe('sprite');
      expect(entity.spriteData?.custom_size, entity.entityId).toEqual([1, 1]);
      expect(entity.physicsEnabled, entity.entityId).toBe(false);
      const picture = entity.spriteData?.texture_asset_id;
      if (picture) expect(isBuiltinSpriteId(picture), picture).toBe(true);
    }
  });

  it('opens close enough to see', () => {
    expect(scene.camera2d?.zoom).toBeGreaterThan(20);
  });

  it('gives every character a body that can be moved, and a camera that follows it', () => {
    const characters = template.sceneData.entities.filter(entity =>
      buildTemplateGameComponents(entity).some(component => component.type === 'characterController'));
    for (const character of characters) {
      expect(character.physics2d?.bodyType, character.entityId).toBe('dynamic');
      const camera = scene.entities.find(entity => entity.activeGameCamera);
      expect(camera?.gameCameraData?.target_entity).toBe(character.entityId);
    }
  });

  it('is described in the gallery as it is', () => {
    expect(entry.entityCount).toBe(template.sceneData.entities.length);
    expect(entry.name).toBe(template.name);
    expect(entry.description).toBe(template.description);
  });
});

// The editor's `forge.scene.restart()` plays a transition and restores nothing, so a round
// that ended with it never began again.
it('starts a new round in its own script', async () => {
  for (const entry of ENTRIES) {
    const { scripts } = await entry.load();
    expect(JSON.stringify(scripts), entry.id).not.toContain('scene.restart(');
  }
});

describe('the way through', () => {
  const GRAVITY_SCALE = 2;
  const surface = (entity: EntitySnapshotData): Surface => {
    const [x, y] = entity.transform.translation;
    const [width, height] = entity.transform.scale;
    return { left: x - width / 2, right: x + width / 2, top: y + height / 2 };
  };

  it.each([
    ['2d-platformer', 2.6, ['coin_1', 'coin_2', 'coin_3', 'coin_4', 'coin_5', 'coin_6', 'goal'], []],
    // The door is out of reach of one jump and in reach of two. That is the game.
    ['2d-metroidvania', 2.6, ['ability_pickup'], ['goal']],
    ['2d-metroidvania', 5, ['goal'], []],
  ])('%s with a jump of %s', async (id, jumpHeight, inReach, outOfReach) => {
    const entry = ENTRIES.find(candidate => candidate.id === id);
    const template = await entry?.load();
    if (!template) throw new Error(`no template ${id}`);
    const find = (entityId: string) => {
      const entity = template.sceneData.entities.find(candidate => candidate.entityId === entityId);
      if (!entity) throw new Error(`no ${entityId}`);
      return entity;
    };
    expect(find('player').physics2d?.gravityScale).toBe(GRAVITY_SCALE);

    const solids = template.sceneData.entities
      .filter(entity => entity.physics2d?.bodyType === 'static' && !entity.physics2d.isSensor)
      .filter(entity => !entity.entityId.startsWith('wall'))
      .map(surface);
    const under = (entityId: string) => {
      const { translation: [x, y], scale: [, height] } = find(entityId).transform;
      return solids.findIndex(s => x >= s.left && x <= s.right && Math.abs(y - height / 2 - s.top) < 0.3);
    };
    const reachable = reachableSurfaces(solids, under('player'), { speed: 6, jumpHeight, gravityScale: GRAVITY_SCALE });
    for (const entityId of inReach) expect(reachable, entityId).toContain(solids[under(entityId)]);
    for (const entityId of outOfReach) expect(reachable, entityId).not.toContain(solids[under(entityId)]);
  });
});
