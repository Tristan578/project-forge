/**
 * 2D Metroidvania Game Template
 *
 * The door stands on a cliff no single jump reaches. Find the star, which teaches
 * the second jump, and come back for it.
 */

import type { GameTemplate } from './index';
import {
  DEADLY,
  followCamera,
  gameManager,
  patrol,
  PICKUP,
  scene2d,
  SIDE_VIEW_BODY,
  SOLID,
  sprite,
  startsAgainAt,
  TOUCH,
} from './sprites2d';

const START: [number, number] = [-4, 0.5];
const LEDGE = { color: [0.16, 0.15, 0.24, 1] as [number, number, number, number], order: -5, body: SOLID };

export const METROIDVANIA_2D_TEMPLATE: GameTemplate = {
  id: '2d-metroidvania',
  name: '2D Metroidvania',
  description: 'Find the star that teaches a second jump, then reach the door on the cliff.',
  category: '2d_metroidvania',
  difficulty: 'intermediate',
  completionMode: 'sandbox',
  thumbnail: {
    gradient: 'linear-gradient(135deg, #06b6d4, #0891b2)',
    icon: 'Layers',
    accentColor: '#06b6d4',
  },
  tags: ['2d', 'metroidvania', 'exploration', 'abilities'],

  sceneData: scene2d('2D Metroidvania', {
    zoom: 48,
    entities: [
      sprite('player', 'Player', START, {
        picture: 'hero',
        order: 10,
        body: SIDE_VIEW_BODY,
        components: [
          { type: 'characterController', characterController: { speed: 6, jumpHeight: 2.6, gravityScale: 2, canDoubleJump: false } },
          startsAgainAt(START),
        ],
      }),
      sprite('backdrop', 'Backdrop', [0, 5], { color: [0.02, 0.02, 0.06, 1], scale: [70, 40], order: -20 }),
      sprite('ground', 'Ground', [0, -5], { ...LEDGE, scale: [44, 10], order: -10 }),
      sprite('wall_left', 'Wall Left', [-22, 8], { ...LEDGE, scale: [1, 16] }),
      sprite('wall_right', 'Wall Right', [22, 8], { ...LEDGE, scale: [1, 16] }),
      // Left: up to the star.
      sprite('ledge_1', 'Ledge_1', [-9, 1.75], { ...LEDGE, scale: [3, 0.5] }),
      sprite('ledge_2', 'Ledge_2', [-13, 3.75], { ...LEDGE, scale: [3, 0.5] }),
      sprite('ledge_3', 'Ledge_3', [-18, 5.75], { ...LEDGE, scale: [5, 0.5] }),
      sprite('ability_pickup', 'AbilityPickup', [-19, 6.5], { picture: 'star', body: TOUCH, components: [PICKUP] }),
      // Right: a cliff four units high. One jump rises 2.6.
      sprite('cliff', 'Cliff', [15, 2], { ...LEDGE, scale: [13, 4] }),
      sprite('goal', 'Goal', [19, 5], { picture: 'door', scale: [2, 2], order: -1, body: { ...TOUCH, size: [0.5, 1] } }),
      sprite('save_point_1', 'SavePoint_1', [3, 0.5], { picture: 'flag', body: TOUCH, components: [{ type: 'checkpoint', checkpoint: { autoSave: true } }] }),
      sprite('enemy_1', 'Enemy_1', [-12, 0.4], { picture: 'slime', scale: [0.8, 0.8], body: TOUCH, components: [patrol(-6, 1.5), DEADLY] }),
      sprite('enemy_2', 'Enemy_2', [11, 4.4], { picture: 'slime', scale: [0.8, 0.8], body: TOUCH, components: [patrol(4, 1.2), DEADLY] }),
      followCamera('player', START),
      gameManager([{ type: 'winCondition', conditionType: 'reachGoal', targetEntityId: 'goal' }]),
    ],
  }),

  scripts: {
    player: {
      source: `// The engine walks and jumps. This adds the second jump once the star is found.
const SECOND_JUMP_SPEED = 12;
let usedSecondJump = false;
let inTheAir = false;

function onUpdate(dt) {
  if (forge.physics.isGrounded(entityId)) {
    usedSecondJump = false;
    inTheAir = false;
    return;
  }
  // The press that left the ground can still count as new here. It is the first jump.
  if (!inTheAir) {
    inTheAir = true;
    return;
  }
  if (!forge.state.get('hasDoubleJump') || usedSecondJump) return;
  if (forge.input.justPressed('jump')) {
    usedSecondJump = true;
    forge.physics2d.setVelocityY(entityId, SECOND_JUMP_SPEED);
  }
}`,
      enabled: true,
    },
    game_manager: {
      source: `let messageTimer = 0;

function say(text) {
  forge.ui.showText('message', text, 25, 40, { fontSize: 24, color: '#ffd24a' });
  messageTimer = 3;
}

function onStart() {
  forge.state.set('hasDoubleJump', false);
  forge.ui.showText('map', 'Goal: reach the door on the cliff', 5, 5, { fontSize: 18, color: '#8fe8d8' });
  forge.ui.showText('hint', 'A/D or arrows to walk, Space to jump', 5, 92, { fontSize: 14, color: '#dddddd' });

  // Reports every 2D touch in the scene, so ask who touched what.
  forge.physics2d.onCollisionEnter((event) => {
    if (forge.scene.getEntityName(event.entityId) !== 'Player') return;
    const name = event.otherEntityName;
    if (name === 'AbilityPickup' && !forge.state.get('hasDoubleJump')) {
      forge.state.set('hasDoubleJump', true);
      forge.ui.updateText('map', 'You can jump again in the air. Now climb the cliff!');
      say('Double jump learned!');
    }
    if (name && name.indexOf('SavePoint_') === 0) say('Progress saved');
  });
}

function onUpdate(dt) {
  if (messageTimer > 0) {
    messageTimer -= dt;
    if (messageTimer <= 0) forge.ui.removeText('message');
  }
}`,
      enabled: true,
    },
  },
};
