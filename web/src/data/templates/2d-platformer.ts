/**
 * 2D Platformer Game Template
 *
 * Run right, jump up the three platforms, collect coins and reach the flag.
 * The engine moves the player, collects the coins and decides the win. The one
 * script writes the numbers on the screen.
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

const START: [number, number] = [-15, 0.5];
const PLATFORMS: Array<[number, number]> = [[-6, 1.75], [0, 3.25], [6, 1.75]];
const COINS: Array<[number, number]> = [[-10, 0.5], [-6, 2.5], [0, 4], [6, 2.5], [9, 0.5], [12, 0.5]];

export const PLATFORMER_2D_TEMPLATE: GameTemplate = {
  id: '2d-platformer',
  name: '2D Platformer',
  description: 'Side-scrolling platformer with jumps, enemies, and collectibles.',
  category: '2d_platformer',
  difficulty: 'beginner',
  thumbnail: {
    gradient: 'linear-gradient(135deg, #3b82f6, #1d4ed8)',
    icon: 'Gamepad2',
    accentColor: '#3b82f6',
  },
  tags: ['2d', 'platformer', 'side-scroller', 'retro'],

  sceneData: scene2d('2D Platformer', {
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
      sprite('ground', 'Ground', [0, -5], { color: [0.13, 0.32, 0.14, 1], scale: [36, 10], order: -10, body: SOLID }),
      sprite('wall_left', 'Wall Left', [-18, 6], { color: [0.08, 0.1, 0.18, 1], scale: [1, 12], order: -9, body: SOLID }),
      sprite('wall_right', 'Wall Right', [18, 6], { color: [0.08, 0.1, 0.18, 1], scale: [1, 12], order: -9, body: SOLID }),
      ...PLATFORMS.map((position, i) =>
        sprite(`platform_${i + 1}`, `Platform_${i + 1}`, position, { color: [0.3, 0.16, 0.08, 1], scale: [4, 0.5], order: -5, body: SOLID }),
      ),
      ...COINS.map((position, i) =>
        sprite(`coin_${i + 1}`, `Coin_${i + 1}`, position, { picture: 'coin', body: TOUCH, components: [PICKUP] }),
      ),
      sprite('enemy_1', 'Enemy_1', [-4, 0.4], { picture: 'slime', scale: [0.8, 0.8], body: TOUCH, components: [patrol(3, 1.5), DEADLY] }),
      sprite('enemy_2', 'Enemy_2', [3, 0.4], { picture: 'slime', scale: [0.8, 0.8], body: TOUCH, components: [patrol(3, 1.2), DEADLY] }),
      sprite('goal', 'Goal', [15.5, 1], { picture: 'flag', scale: [2, 2], order: -1, body: { ...TOUCH, size: [0.5, 1] } }),
      sprite('tree_1', 'Tree_1', [-12.5, 1], { picture: 'tree', scale: [2, 2], order: -2 }),
      sprite('tree_2', 'Tree_2', [10.5, 1], { picture: 'tree', scale: [2, 2], order: -2 }),
      followCamera('player', START),
      gameManager([{ type: 'winCondition', conditionType: 'reachGoal', targetEntityId: 'goal' }]),
    ],
  }),

  scripts: {
    game_manager: {
      source: `// The engine collects the coins and decides the win. This shows the score.
const TOTAL = 6;
const taken = {};
let score = 0;

function onStart() {
  forge.ui.showText('score', 'Coins: 0 / ' + TOTAL, 5, 5, { fontSize: 20, color: '#ffd700' });
  forge.ui.showText('hint', 'A/D or arrows to walk, Space to jump. Reach the flag!', 5, 90, {
    fontSize: 14, color: '#dddddd'
  });

  // Reports every 2D touch in the scene, so ask who touched what.
  forge.physics2d.onCollisionEnter((event) => {
    if (forge.scene.getEntityName(event.entityId) !== 'Player') return;
    const name = event.otherEntityName;
    if (!name || name.indexOf('Coin_') !== 0 || taken[name]) return;
    taken[name] = true;
    score++;
    forge.ui.updateText('score', 'Coins: ' + score + ' / ' + TOTAL);
  });
}

function onUpdate(dt) {
  if (forge.input.justPressed('jump')) forge.ui.removeText('hint');
}`,
      enabled: true,
    },
  },
};
