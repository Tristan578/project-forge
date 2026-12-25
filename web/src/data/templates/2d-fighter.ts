/**
 * 2D Fighter Game Template
 *
 * Two players on one keyboard. Whoever knocks the other down wins, and the next
 * round begins.
 */

import type { GameTemplate } from './index';
import {
  gameManager,
  scene2d,
  sprite,
} from './sprites2d';

const key = (name: string, value: string) => ({
  name,
  actionType: { type: 'Digital' as const },
  sources: [{ type: 'Key' as const, value }],
  deadZone: 0.1,
});

export const FIGHTER_2D_TEMPLATE: GameTemplate = {
  id: '2d-fighter',
  name: '2D Fighter',
  description: 'Two players on one keyboard. Walk up, hit, and knock the other one down.',
  category: '2d_fighter',
  difficulty: 'intermediate',
  // A knockout starts the next fight.
  completionMode: 'endless',
  thumbnail: {
    gradient: 'linear-gradient(135deg, #f59e0b, #d97706)',
    icon: 'Swords',
    accentColor: '#f59e0b',
  },
  tags: ['2d', 'fighting', 'pvp', 'action'],

  sceneData: scene2d('2D Fighter', {
    zoom: 40,
    // Every action, not only the second player's: a scene that names its actions
    // has those and no others. The usual ones give the arrows to "move_left" and
    // "move_right" too, and one key would move both fighters.
    inputBindings: {
      p1_left: key('p1_left', 'KeyA'),
      p1_right: key('p1_right', 'KeyD'),
      p1_attack: key('p1_attack', 'KeyJ'),
      p2_left: key('p2_left', 'ArrowLeft'),
      p2_right: key('p2_right', 'ArrowRight'),
      p2_attack: key('p2_attack', 'Enter'),
    },
    entities: [
      sprite('backdrop', 'Backdrop', [0, 3], { color: [0.1, 0.05, 0.14, 1], scale: [30, 16], order: -20 }),
      sprite('floor', 'Floor', [0, -5.5], { color: [0.2, 0.11, 0.06, 1], scale: [30, 9], order: -10 }),
      sprite('pillar_left', 'Pillar Left', [-8, 1.5], { color: [0.12, 0.12, 0.16, 1], scale: [0.6, 5], order: -9 }),
      sprite('pillar_right', 'Pillar Right', [8, 1.5], { color: [0.12, 0.12, 0.16, 1], scale: [0.6, 5], order: -9 }),
      sprite('player1', 'Player1', [-4, 0.25], { picture: 'hero', scale: [2.5, 2.5], order: 2 }),
      sprite('player2', 'Player2', [4, 0.25], { picture: 'person', scale: [2.5, 2.5], order: 1 }),
      gameManager(),
    ],
  }),

  scripts: {
    game_manager: {
      source: `// The whole fight, for both players. p1_* and p2_* are this scene's own
// actions; change their keys under Input Bindings.
const SPEED = 5;
const REACH = 2.6;
const DAMAGE = 10;
const COOLDOWN = 0.4;

const fighters = [
  { name: 'Player1', keys: 'p1', hp: 100, x: -4, cooldown: 0, flash: 0, color: '#6fb1ff' },
  { name: 'Player2', keys: 'p2', hp: 100, x: 4, cooldown: 0, flash: 0, color: '#ff8a8a' },
];
let over = false;
let restartTimer = 0;

function hpText(i) {
  return 'P' + (i + 1) + ' HP: ' + fighters[i].hp;
}

function onStart() {
  forge.ui.showText('p1_hp', hpText(0), 5, 5, { fontSize: 20, color: fighters[0].color });
  forge.ui.showText('p2_hp', hpText(1), 75, 5, { fontSize: 20, color: fighters[1].color });
  forge.ui.showText('p1_hint', 'P1: A/D to walk, J to hit', 5, 92, { fontSize: 14, color: '#dddddd' });
  forge.ui.showText('p2_hint', 'P2: arrows to walk, Enter to hit', 60, 92, { fontSize: 14, color: '#dddddd' });
}

function attack(i) {
  const me = fighters[i];
  const other = fighters[1 - i];
  me.cooldown = COOLDOWN;
  if (Math.abs(me.x - other.x) > REACH) return;
  other.hp = Math.max(0, other.hp - DAMAGE);
  other.flash = 0.15;
  // Pushed back, so a fight is more than one key.
  other.x += (other.x >= me.x ? 1 : -1) * 0.5;
  forge.ui.updateText(other.keys + '_hp', hpText(1 - i));
  if (other.hp > 0) return;
  over = true;
  restartTimer = 4;
  forge.ui.showText('winner', 'PLAYER ' + (i + 1) + ' WINS!', 32, 40, { fontSize: 36, color: me.color });
}

// The next round: both back to their corners with full strength.
function nextRound() {
  over = false;
  forge.ui.removeText('winner');
  for (let i = 0; i < 2; i++) {
    fighters[i].hp = 100;
    fighters[i].x = i === 0 ? -4 : 4;
    forge.ui.updateText(fighters[i].keys + '_hp', hpText(i));
  }
}

function onUpdate(dt) {
  if (restartTimer > 0) {
    restartTimer -= dt;
    if (restartTimer <= 0) nextRound();
  }

  const left = [forge.input.isPressed('p1_left'), forge.input.isPressed('p2_left')];
  const right = [forge.input.isPressed('p1_right'), forge.input.isPressed('p2_right')];
  const hit = [forge.input.justPressed('p1_attack'), forge.input.justPressed('p2_attack')];

  for (let i = 0; i < 2; i++) {
    const me = fighters[i];
    me.cooldown = Math.max(0, me.cooldown - dt);
    if (!over) {
      if (left[i]) me.x -= SPEED * dt;
      if (right[i]) me.x += SPEED * dt;
      if (hit[i] && me.cooldown <= 0) attack(i);
    }
    me.x = Math.max(-7, Math.min(7, me.x));

    const id = forge.scene.findByNameExact(me.name)[0];
    const at = id && forge.getTransform(id);
    if (!at) continue;
    forge.setPosition(id, me.x, at.position[1], at.position[2]);
    if (me.flash > 0) {
      me.flash -= dt;
      if (me.flash > 0) forge.setColor(id, 1, 0.3, 0.3, 1);
      else forge.setColor(id, 1, 1, 1, 1);
    }
  }
}`,
      enabled: true,
    },
  },
};
