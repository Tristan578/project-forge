/**
 * 2D Top-Down Game Template
 *
 * Walk through a walled garden, talk to two people and find every gem.
 * The engine moves the player and ends the game when the last gem is found. The
 * script shows what people say.
 */

import type { GameTemplate } from './index';
import {
  followCamera,
  gameManager,
  PICKUP,
  scene2d,
  SOLID,
  sprite,
  TOP_VIEW_BODY,
  TOUCH,
} from './sprites2d';

const WALL = { color: [0.1, 0.13, 0.2, 1] as [number, number, number, number], order: -5, body: SOLID };
const GEMS: Array<[number, number]> = [[8, -5], [-9, 6], [9, 6], [-9, -6], [0, 6]];

export const TOPDOWN_2D_TEMPLATE: GameTemplate = {
  id: '2d-topdown',
  name: '2D Top-Down RPG',
  description: 'Explore a walled garden, talk to people and find every gem.',
  category: '2d_topdown',
  difficulty: 'beginner',
  completionMode: 'sandbox',
  thumbnail: {
    gradient: 'linear-gradient(135deg, #10b981, #059669)',
    icon: 'Map',
    accentColor: '#10b981',
  },
  tags: ['2d', 'rpg', 'exploration', 'dialogue'],

  sceneData: scene2d('2D Top-Down Adventure', {
    zoom: 48,
    entities: [
      sprite('floor', 'Floor', [0, 0], { color: [0.18, 0.38, 0.17, 1], scale: [24, 16], order: -20 }),
      sprite('player', 'Player', [0, 0], {
        picture: 'hero',
        order: 10,
        body: TOP_VIEW_BODY,
        components: [
          { type: 'characterController', characterController: { speed: 5, jumpHeight: 2, gravityScale: 0, canDoubleJump: false } },
        ],
      }),
      sprite('wall_top', 'Wall Top', [0, 8], { ...WALL, scale: [25, 1] }),
      sprite('wall_bottom', 'Wall Bottom', [0, -8], { ...WALL, scale: [25, 1] }),
      sprite('wall_left', 'Wall Left', [-12, 0], { ...WALL, scale: [1, 16] }),
      sprite('wall_right', 'Wall Right', [12, 0], { ...WALL, scale: [1, 16] }),
      sprite('hedge_1', 'Hedge_1', [-5, 3], { ...WALL, scale: [5, 1] }),
      sprite('hedge_2', 'Hedge_2', [5, -2], { ...WALL, scale: [1, 6] }),
      sprite('tree_1', 'Tree_1', [6, 4], { picture: 'tree', scale: [2, 2], body: SOLID }),
      sprite('tree_2', 'Tree_2', [-7, -3], { picture: 'tree', scale: [2, 2], body: SOLID }),
      sprite('npc_1', 'NPC_1', [-3, -2], { picture: 'person', body: SOLID }),
      sprite('npc_2', 'NPC_2', [3, 3], { picture: 'person', body: SOLID }),
      ...GEMS.map((position, i) =>
        sprite(`item_${i + 1}`, `Item_${i + 1}`, position, { picture: 'gem', scale: [0.8, 0.8], body: TOUCH, components: [PICKUP] }),
      ),
      followCamera('player', [0, 0]),
      gameManager([{ type: 'winCondition', conditionType: 'collectAll' }]),
    ],
  }),

  scripts: {
    game_manager: {
      source: `// The engine collects the gems and decides the win. This keeps the score and
// lets people talk.
const TOTAL = 5;
const TALK_DISTANCE = 2;
const LINES = {
  NPC_1: 'Welcome, traveler! Five gems are hidden in this garden.',
  NPC_2: 'Look in the corners, and behind the hedges.',
};
const found = {};
let score = 0;
let talkTimer = 0;

function onStart() {
  forge.ui.showText('score', 'Gems: 0 / ' + TOTAL, 5, 5, { fontSize: 20, color: '#7fe3f0' });
  forge.ui.showText('hint', 'WASD or arrows to walk, E to talk', 5, 92, { fontSize: 14, color: '#dddddd' });

  // Reports every 2D touch in the scene, so ask who touched what.
  forge.physics2d.onCollisionEnter((event) => {
    if (forge.scene.getEntityName(event.entityId) !== 'Player') return;
    const name = event.otherEntityName;
    if (!name || name.indexOf('Item_') !== 0 || found[name]) return;
    found[name] = true;
    score++;
    forge.ui.updateText('score', 'Gems: ' + score + ' / ' + TOTAL);
  });
}

function onUpdate(dt) {
  if (talkTimer > 0) {
    talkTimer -= dt;
    if (talkTimer <= 0) forge.ui.removeText('talk');
  }
  if (!forge.input.justPressed('interact')) return;

  const player = forge.scene.findByNameExact('Player')[0];
  const at = player && forge.getTransform(player);
  if (!at) return;
  for (const name in LINES) {
    const person = forge.scene.findByNameExact(name)[0];
    const there = person && forge.getTransform(person);
    if (!there) continue;
    const dx = there.position[0] - at.position[0];
    const dy = there.position[1] - at.position[1];
    if (Math.sqrt(dx * dx + dy * dy) > TALK_DISTANCE) continue;
    forge.ui.showText('talk', LINES[name], 10, 80, { fontSize: 18, color: '#ffe08a' });
    talkTimer = 4;
    return;
  }
}`,
      enabled: true,
    },
  },
};
