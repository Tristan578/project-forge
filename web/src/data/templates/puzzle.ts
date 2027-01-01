/**
 * Block Puzzle Game Template
 *
 * Push blocks onto pressure plates to open a door and escape.
 */

import type { GameTemplate } from './index';

export const PUZZLE_TEMPLATE: GameTemplate = {
  id: 'puzzle',
  name: 'Block Puzzle',
  description: 'Push blocks onto pressure plates to open doors and escape.',
  category: 'puzzle',
  difficulty: 'intermediate',
  thumbnail: {
    gradient: 'linear-gradient(135deg, #8b5cf6, #6d28d9)',
    icon: 'Puzzle',
    accentColor: '#8b5cf6',
  },
  tags: ['3d', 'puzzle', 'logic', 'physics'],


  sceneData: {
    formatVersion: 3,
    metadata: {
      name: 'Block Puzzle',
      createdAt: new Date().toISOString(),
      modifiedAt: new Date().toISOString(),
    },
    environment: {
      skyboxBrightness: 1.0,
      iblIntensity: 1.0,
      iblRotationDegrees: 0,
      clearColor: [0.8, 0.8, 0.9],
      fogEnabled: false,
      fogColor: [0.5, 0.5, 0.5],
      fogStart: 10,
      fogEnd: 50,
      skyboxPreset: 'studio',
      skyboxAssetId: null,
    },
    ambientLight: {
      color: [1, 1, 1],
      brightness: 500,
    },
    inputBindings: {},
    postProcessing: {
      bloomEnabled: false,
      bloomIntensity: 0.0,
      bloomThreshold: 1.0,
      chromaticAberrationEnabled: false,
      chromaticAberrationIntensity: 0.0,
      colorGradingEnabled: false,
      colorGradingExposure: 0.0,
      colorGradingContrast: 1.0,
      colorGradingSaturation: 1.0,
      sharpeningEnabled: false,
      sharpeningIntensity: 0.0,
    },
    entities: [
      // Player
      {
        entityId: 'player',
        entityName: 'Player',
        entityType: 'Capsule',
        parentId: null,
        visible: true,
        transform: {
          // In the editor's view, which Play uses, also when the window is as high as it is wide.
          translation: [0, 1, 3],
          rotation: [0, 0, 0, 1],
          scale: [0.5, 0.8, 0.5],
        },
        material: {
          baseColor: [0.2, 0.4, 1.0, 1.0],
          metallic: 0.7,
          perceptualRoughness: 0.3,
          reflectance: 0.5,
          emissive: [0, 0, 0, 0],
          emissiveExposureWeight: 0,
          alphaMode: 'opaque',
          alphaCutoff: 0.5,
          doubleSided: false,
          unlit: false,
        },
        physics: {
          data: {
            bodyType: 'dynamic',
            colliderShape: 'capsule',
            restitution: 0.0,
            friction: 0.5,
            density: 1.0,
            gravityScale: 1.0,
            lockTranslationX: false,
            lockTranslationY: false,
            lockTranslationZ: false,
            lockRotationX: true,
            lockRotationY: true,
            lockRotationZ: true,
            isSensor: false,
          },
          enabled: true,
        },
        gameComponents: [
          {
            type: 'characterController',
            speed: 4,
            jumpHeight: 0,
            canDoubleJump: false,
            gravityScale: 1.0,
          },
        ],
      },
      // Floor
      {
        entityId: 'floor',
        entityName: 'Floor',
        entityType: 'Cube',
        parentId: null,
        visible: true,
        transform: {
          // It reaches past the door, to the exit.
          translation: [0, -0.5, -2],
          rotation: [0, 0, 0, 1],
          scale: [14, 1, 16],
        },
        material: {
          baseColor: [0.9, 0.85, 0.7, 1.0],
          metallic: 0.0,
          perceptualRoughness: 0.85,
          reflectance: 0.5,
          emissive: [0, 0, 0, 0],
          emissiveExposureWeight: 0,
          alphaMode: 'opaque',
          alphaCutoff: 0.5,
          doubleSided: false,
          unlit: false,
        },
        physics: {
          data: {
            bodyType: 'fixed',
            colliderShape: 'cuboid',
            restitution: 0.0,
            friction: 0.8,
            density: 1.0,
            gravityScale: 1.0,
            lockTranslationX: false,
            lockTranslationY: false,
            lockTranslationZ: false,
            lockRotationX: false,
            lockRotationY: false,
            lockRotationZ: false,
            isSensor: false,
          },
          enabled: true,
        },
      },
      // Blocks 1-3
      ...([[2, 0.5, 0], [-2, 0.5, -3], [0, 0.5, 2]] as [number, number, number][]).map((pos, i) => ({
        entityId: `block_${String(i + 1).padStart(2, '0')}`,
        entityName: `Block_${String(i + 1).padStart(2, '0')}`,
        entityType: 'Cube',
        parentId: null,
        visible: true,
        transform: {
          translation: pos,
          rotation: [0, 0, 0, 1] as [number, number, number, number],
          scale: [1, 1, 1] as [number, number, number],
        },
        material: {
          baseColor: [0.6, 0.4, 0.2, 1.0],
          metallic: 0.0,
          perceptualRoughness: 0.6,
          reflectance: 0.5,
          emissive: [0, 0, 0, 0],
          emissiveExposureWeight: 0,
          alphaMode: 'opaque',
          alphaCutoff: 0.5,
          doubleSided: false,
          unlit: false,
        },
        physics: {
          data: {
            bodyType: 'dynamic',
            colliderShape: 'cuboid',
            restitution: 0.0,
            friction: 0.2,
            density: 0.2,
            gravityScale: 1.0,
            lockTranslationX: false,
            lockTranslationY: true,
            lockTranslationZ: false,
            lockRotationX: true,
            lockRotationY: true,
            lockRotationZ: true,
            isSensor: false,
          },
          enabled: true,
        },
      })),
      // Pressure Plates 1-3. Each is in line with a block, on the far side of it from the player.
      ...([[4, 0.05, 0], [-4, 0.05, -3], [0, 0.05, -1]] as [number, number, number][]).map((pos, i) => ({
        entityId: `plate_${String(i + 1).padStart(2, '0')}`,
        entityName: `Plate_${String(i + 1).padStart(2, '0')}`,
        entityType: 'Cube',
        parentId: null,
        visible: true,
        transform: {
          translation: pos,
          rotation: [0, 0, 0, 1] as [number, number, number, number],
          scale: [1.1, 0.1, 1.1] as [number, number, number],
        },
        material: {
          baseColor: [0.2, 0.8, 0.2, 0.8],
          metallic: 0.3,
          perceptualRoughness: 0.5,
          reflectance: 0.5,
          emissive: [0.0, 0.2, 0.0, 1.0],
          emissiveExposureWeight: 0.5,
          alphaMode: 'blend',
          alphaCutoff: 0.5,
          doubleSided: false,
          unlit: false,
        },
        physics: {
          data: {
            bodyType: 'fixed',
            colliderShape: 'cuboid',
            restitution: 0.0,
            friction: 0.0,
            density: 1.0,
            gravityScale: 1.0,
            lockTranslationX: false,
            lockTranslationY: false,
            lockTranslationZ: false,
            lockRotationX: false,
            lockRotationY: false,
            lockRotationZ: false,
            isSensor: true,
          },
          enabled: true,
        },
        gameComponents: [
          {
            type: 'triggerZone',
            eventName: 'plate_activated',
          },
        ],
      })),
      // Door
      {
        entityId: 'door',
        entityName: 'Door',
        entityType: 'Cube',
        parentId: null,
        visible: true,
        transform: {
          translation: [0, 1.5, -6] as [number, number, number],
          rotation: [0, 0, 0, 1] as [number, number, number, number],
          scale: [3, 3, 0.3] as [number, number, number],
        },
        material: {
          baseColor: [0.8, 0.2, 0.2, 1.0],
          metallic: 0.6,
          perceptualRoughness: 0.3,
          reflectance: 0.5,
          emissive: [0, 0, 0, 0],
          emissiveExposureWeight: 0,
          alphaMode: 'opaque',
          alphaCutoff: 0.5,
          doubleSided: false,
          unlit: false,
        },
        physics: {
          data: {
            bodyType: 'fixed',
            colliderShape: 'cuboid',
            restitution: 0.0,
            friction: 0.5,
            density: 1.0,
            gravityScale: 1.0,
            lockTranslationX: false,
            lockTranslationY: false,
            lockTranslationZ: false,
            lockRotationX: false,
            lockRotationY: false,
            lockRotationZ: false,
            isSensor: false,
          },
          enabled: true,
        },
      },
      // Exit Zone
      {
        entityId: 'exit_zone',
        entityName: 'ExitZone',
        entityType: 'Cube',
        parentId: null,
        visible: false,
        transform: {
          translation: [0, 0.5, -8] as [number, number, number],
          rotation: [0, 0, 0, 1] as [number, number, number, number],
          scale: [2, 1, 2] as [number, number, number],
        },
        material: {
          baseColor: [1, 1, 1, 1],
          metallic: 0,
          perceptualRoughness: 0.5,
          reflectance: 0.5,
          emissive: [0, 0, 0, 0],
          emissiveExposureWeight: 0,
          alphaMode: 'opaque',
          alphaCutoff: 0.5,
          doubleSided: false,
          unlit: false,
        },
        physics: {
          data: {
            bodyType: 'fixed',
            colliderShape: 'cuboid',
            restitution: 0.0,
            friction: 0.0,
            density: 1.0,
            gravityScale: 1.0,
            lockTranslationX: false,
            lockTranslationY: false,
            lockTranslationZ: false,
            lockRotationX: false,
            lockRotationY: false,
            lockRotationZ: false,
            isSensor: true,
          },
          enabled: true,
        },
      },
      // Walls: the back, the two sides, and the front, which leaves the door free from x = -1.5 to 1.5.
      // The front is in pieces that get wider away from the door. The engine counts the scale of a
      // collider twice (#10666), and two long pieces would close the door for good.
      ...([
        [0, 1, 6, 14, 2, 0.3], [-6, 1, 0, 0.3, 2, 12], [6, 1, 0, 0.3, 2, 12],
        [-2, 1, -6, 1, 2, 0.3], [-3.5, 1, -6, 2, 2, 0.3], [-5.5, 1, -6, 2, 2, 0.3],
        [2, 1, -6, 1, 2, 0.3], [3.5, 1, -6, 2, 2, 0.3], [5.5, 1, -6, 2, 2, 0.3],
      ] as number[][]).map((params, i) => ({
        entityId: `wall_${i + 1}`,
        entityName: `Wall_${i + 1}`,
        entityType: 'Cube',
        parentId: null,
        visible: true,
        transform: {
          translation: [params[0], params[1], params[2]] as [number, number, number],
          rotation: [0, 0, 0, 1] as [number, number, number, number],
          scale: [params[3], params[4], params[5]] as [number, number, number],
        },
        material: {
          baseColor: [0.5, 0.5, 0.5, 1.0],
          metallic: 0.1,
          perceptualRoughness: 0.7,
          reflectance: 0.5,
          emissive: [0, 0, 0, 0],
          emissiveExposureWeight: 0,
          alphaMode: 'opaque',
          alphaCutoff: 0.5,
          doubleSided: false,
          unlit: false,
        },
        physics: {
          data: {
            bodyType: 'fixed',
            colliderShape: 'cuboid',
            restitution: 0.0,
            friction: 0.5,
            density: 1.0,
            gravityScale: 1.0,
            lockTranslationX: false,
            lockTranslationY: false,
            lockTranslationZ: false,
            lockRotationX: false,
            lockRotationY: false,
            lockRotationZ: false,
            isSensor: false,
          },
          enabled: true,
        },
      })),
      // Game Manager
      {
        entityId: 'game_manager',
        entityName: 'GameManager',
        entityType: 'Cube',
        parentId: null,
        visible: false,
        transform: {
          translation: [0, -10, 0],
          rotation: [0, 0, 0, 1],
          scale: [0.1, 0.1, 0.1],
        },
        material: {
          baseColor: [1, 1, 1, 1],
          metallic: 0,
          perceptualRoughness: 0.5,
          reflectance: 0.5,
          emissive: [0, 0, 0, 0],
          emissiveExposureWeight: 0,
          alphaMode: 'opaque',
          alphaCutoff: 0.5,
          doubleSided: false,
          unlit: false,
        },
        gameComponents: [
          { type: 'winCondition', conditionType: 'reachGoal', targetEntityId: 'exit_zone' },
        ],
      },
      // Sun
      {
        entityId: 'sun',
        entityName: 'Sun',
        entityType: 'DirectionalLight',
        parentId: null,
        visible: true,
        transform: {
          translation: [5, 15, 5],
          rotation: [0, 0, 0, 1],
          scale: [1, 1, 1],
        },
        light: {
          lightType: 'directional',
          color: [1.0, 0.95, 0.9],
          intensity: 5000,
          shadowsEnabled: true,
          shadowDepthBias: 0.02,
          shadowNormalBias: 1.8,
          range: 0,
          radius: 0,
          innerAngle: 0,
          outerAngle: 0,
        },
      },
    ],
  },

  scripts: {
    ...Object.fromEntries(['plate_01', 'plate_02', 'plate_03'].map((plate) => [plate, {
      source: `// Pressure Plate -- holds the first block that is pushed onto it. The door reads it.
const BLOCKS = ["block_01", "block_02", "block_03"];
const REACH = 0.4;
let held = null;

function onUpdate(_dt) {
  const plate = forge.getTransform(entityId);
  if (!plate) return;
  const [x, , z] = plate.position;
  if (!held) {
    held = BLOCKS.find((block) => {
      const at = forge.getTransform(block)?.position;
      return at && Math.abs(at[0] - x) < REACH && Math.abs(at[2] - z) < REACH;
    }) || null;
    if (!held) return;
    forge.state.set("down_" + entityId, true);
    forge.state.set("placed_" + held, true);
    forge.setColor(entityId, 1.0, 0.85, 0.2);
  }
  // It stays there, so that it cannot be pushed off again by accident.
  forge.setPosition(held, x, 0.5, z);
}`,
      enabled: true,
    }])),
    door: {
      source: `// Door Controller -- sinks into the ground when a block is on each plate
const PLATES = ["plate_01", "plate_02", "plate_03"];
let isOpen = false;

function onStart() {
  for (const plate of PLATES) forge.state.set("down_" + plate, false);
}

function onUpdate(_dt) {
  if (isOpen || !PLATES.every((plate) => forge.state.get("down_" + plate))) return;
  isOpen = true;
  forge.setPosition(entityId, 0, -5, -6);
}`,
      enabled: true,
    },
    exit_zone: {
      source: `// Exit Zone -- win when player reaches here (door must be open)
let hasWon = false;

function onStart() {
  const players = forge.scene.findByName("Player");
  if (players.length > 0) {
    forge.physics.onCollisionEnter(entityId, (otherId) => {
      if (otherId === players[0] && !hasWon) {
        hasWon = true;
        forge.ui.showText("win", "PUZZLE SOLVED!", 30, 40, {
          fontSize: 42, color: "#8b5cf6"
        });
        forge.ui.showText("winSub", "You opened the door and escaped!", 25, 55, {
          fontSize: 18, color: "#ffffff"
        });
      }
    });
  }
}

function onUpdate(_dt) {}`,
      enabled: true,
    },
    game_manager: {
      source: `// Puzzle Manager -- hint, and blocks back to where they started
const STARTS = { block_01: [2, 0], block_02: [-2, -3], block_03: [0, 2] };

function onStart() {
  for (const block of Object.keys(STARTS)) forge.state.set("placed_" + block, false);
  // Two short texts, because one long one runs out of a small window. At the top, because the
  // editor's own panels cover the bottom.
  forge.ui.showText("hint", "WASD: push a block onto each green plate, then use the red door.", 5, 14, {
    fontSize: 14, color: "#ffffff"
  });
  forge.ui.showText("hintStuck", "Stuck? E starts over with the blocks that are left.", 5, 21, {
    fontSize: 14, color: "#ffffff"
  });
}

let wasPressed = false;
let step = 0;
let from = null;
let held = [];

// A block that was sliding goes on sliding when it is put back. So each is held in its place
// until the player is close enough to push it.
function holdBlocks() {
  const player = forge.getTransform("player")?.position;
  held = held.filter((block) => {
    const [x, z] = STARTS[block];
    if (player && player[1] < 3 && Math.hypot(player[0] - x, player[2] - z) < 0.9) return false;
    forge.setPosition(block, x, 0.5, z);
    return true;
  });
}

function onUpdate(_dt) {
  // A block in a corner cannot be pulled out again. The ones on a plate stay there.
  // The player goes back as well, or a block could land on them.
  const isPressed = forge.input.isPressed("interact");
  if (isPressed && !wasPressed && step === 0) {
    from = forge.getTransform("player")?.position || [0, 1, 3];
    step = 1;
  }
  wasPressed = isPressed;
  if (step === 0) return holdBlocks();
  // Up, across and down again. On the ground the player would hit every block on the way.
  if (step <= 3) {
    forge.setPosition("player", from[0], 4, from[2]);
  } else if (step <= 7) {
    forge.setPosition("player", 0, 4, 3);
    held = Object.keys(STARTS).filter((block) => !forge.state.get("placed_" + block));
    holdBlocks();
  } else {
    forge.setPosition("player", 0, 1, 3);
    step = -1;
  }
  step += 1;
}`,
      enabled: true,
    },
  },
};
