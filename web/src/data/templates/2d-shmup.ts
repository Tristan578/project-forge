/**
 * 2D Shoot-em-up Game Template
 *
 * Clear the screen of slimes before they touch you three times.
 * One script runs the whole round, because everything in it moves by rule rather
 * than by physics: the ship, the shots and the formation.
 */

import type { GameTemplate } from './index';
import {
  gameManager,
  scene2d,
  sprite,
} from './sprites2d';

const FORMATION = Array.from({ length: 8 }, (_, i): [number, number] => [((i % 4) - 1.5) * 2.5, 6 - Math.floor(i / 4) * 2]);
const STARS: Array<[number, number]> = [[-7, 5], [-4, -1], [-1, 3], [2, -4], [5, 1], [7, 6]];

export const SHMUP_2D_TEMPLATE: GameTemplate = {
  id: '2d-shmup',
  name: '2D Shoot-em-up',
  description: 'Fly, dodge and shoot until the whole formation is gone.',
  category: '2d_shmup',
  difficulty: 'intermediate',
  // Its script ends it with forge.game.win(), which the check before Play cannot see.
  completionMode: 'narrative',
  thumbnail: {
    gradient: 'linear-gradient(135deg, #ef4444, #b91c1c)',
    icon: 'Target',
    accentColor: '#ef4444',
  },
  tags: ['2d', 'shooter', 'shmup', 'arcade'],

  sceneData: scene2d('2D Shoot-em-up', {
    zoom: 40,
    entities: [
      sprite('space', 'Space', [0, 0], { color: [0.01, 0.01, 0.04, 1], scale: [40, 24], order: -20 }),
      sprite('player', 'Player', [0, -6], { picture: 'star', order: 10 }),
      ...FORMATION.map((position, i) => sprite(`enemy_${i + 1}`, `Enemy_${i + 1}`, position, { picture: 'slime' })),
      // Shots wait below the screen until they are fired.
      ...Array.from({ length: 6 }, (_, i) =>
        sprite(`shot_${i + 1}`, `Shot_${i + 1}`, [0, -40], { color: [0.4, 0.95, 1, 1], scale: [0.2, 0.6], order: 5 }),
      ),
      ...STARS.map((position, i) =>
        sprite(`bg_star_${i + 1}`, `BgStar_${i + 1}`, position, { color: [0.6, 0.6, 0.7, 1], scale: [0.12, 0.12], order: -10 }),
      ),
      gameManager(),
    ],
  }),

  scripts: {
    game_manager: {
      source: `// The whole round. Change the numbers here to make it easier or harder.
const SHIP_SPEED = 8;
const SHOT_SPEED = 14;
const FIRE_EVERY = 0.25;
const SLIME_SPEED = 1.5;
const FALL_SPEED = 0.25;
const PARKED = -40;

let ship = null;
let home = null;
let formation = [];
let slimes = [];
let shots = [];
let direction = 1;
let fireTimer = 0;
let score = 0;
let lives = 3;
let over = false;
let restartTimer = 0;

// Where a thing is lives here, so that a hit counts in the frame it happens.
function load(name) {
  const id = forge.scene.findByNameExact(name)[0];
  const at = id && forge.getTransform(id);
  return at ? { id: id, x: at.position[0], y: at.position[1], z: at.position[2] } : null;
}
function place(thing) {
  forge.setPosition(thing.id, thing.x, thing.y, thing.z);
}
function close(a, b, distance) {
  return Math.abs(a.x - b.x) < distance && Math.abs(a.y - b.y) < distance;
}

function onStart() {
  forge.ui.showText('score', 'Score: 0', 5, 5, { fontSize: 20, color: '#66f0ff' });
  forge.ui.showText('lives', 'Lives: 3', 5, 10, { fontSize: 18, color: '#ff8080' });
  forge.ui.showText('hint', 'WASD or arrows to fly, hold J or the mouse to shoot', 5, 92, {
    fontSize: 14, color: '#dddddd'
  });
}

function begin() {
  ship = load('Player');
  for (let i = 1; i <= 8; i++) { const slime = load('Enemy_' + i); if (slime) formation.push(slime); }
  for (let i = 1; i <= 6; i++) { const shot = load('Shot_' + i); if (shot) shots.push(shot); }
  home = { x: ship.x, y: ship.y };
  slimes = formation.map(function (slime) { return Object.assign({}, slime); });
}

// After a defeat: everything back to where it began.
function again() {
  over = false;
  score = 0;
  lives = 3;
  direction = 1;
  ship.x = home.x;
  ship.y = home.y;
  slimes = formation.map(function (slime) { return Object.assign({}, slime); });
  for (const slime of slimes) { place(slime); forge.setVisibility(slime.id, true); }
  for (const shot of shots) { shot.y = PARKED; place(shot); }
  forge.game.setScore(0);
  forge.ui.updateText('score', 'Score: 0');
  forge.ui.updateText('lives', 'Lives: 3');
  forge.ui.removeText('gameover');
}

function onUpdate(dt) {
  if (restartTimer > 0) {
    restartTimer -= dt;
    if (restartTimer <= 0) again();
  }
  if (over) return;
  // Positions are known from the first frame on.
  if (!ship) { begin(); if (!ship) return; }

  if (forge.input.isPressed('move_left')) ship.x -= SHIP_SPEED * dt;
  if (forge.input.isPressed('move_right')) ship.x += SHIP_SPEED * dt;
  if (forge.input.isPressed('move_up')) ship.y += SHIP_SPEED * dt;
  if (forge.input.isPressed('move_down')) ship.y -= SHIP_SPEED * dt;
  ship.x = Math.max(-8, Math.min(8, ship.x));
  ship.y = Math.max(-7, Math.min(7, ship.y));
  place(ship);

  fireTimer -= dt;
  if (forge.input.isPressed('action_primary') && fireTimer <= 0) {
    const ready = shots.find(function (shot) { return shot.y === PARKED; });
    if (ready) {
      fireTimer = FIRE_EVERY;
      ready.x = ship.x;
      ready.y = ship.y + 0.8;
    }
  }

  // The formation goes from side to side and comes a little lower.
  let turn = false;
  for (const slime of slimes) {
    slime.x += SLIME_SPEED * direction * dt;
    slime.y -= FALL_SPEED * dt;
    if (slime.x * direction > 8) turn = true;
    if (slime.y < -8) slime.y = 7;
  }
  if (turn) direction = -direction;

  for (const shot of shots) {
    if (shot.y === PARKED) continue;
    shot.y += SHOT_SPEED * dt;
    const hit = slimes.findIndex(function (slime) { return close(slime, shot, 0.7); });
    if (hit >= 0) {
      forge.setVisibility(slimes[hit].id, false);
      slimes.splice(hit, 1);
      score += 10;
      forge.ui.updateText('score', 'Score: ' + score);
      forge.game.setScore(score);
    }
    if (hit >= 0 || shot.y > 9) shot.y = PARKED;
    place(shot);
  }

  const touching = slimes.findIndex(function (slime) { return close(slime, ship, 0.8); });
  if (touching >= 0) {
    forge.setVisibility(slimes[touching].id, false);
    slimes.splice(touching, 1);
    lives--;
    forge.ui.updateText('lives', 'Lives: ' + lives);
    if (lives <= 0) {
      over = true;
      forge.ui.showText('gameover', 'GAME OVER', 35, 45, { fontSize: 36, color: '#ff5050' });
      restartTimer = 3;
      return;
    }
  }
  for (const slime of slimes) place(slime);

  if (slimes.length === 0) {
    over = true;
    forge.game.win();
  }
}`,
      enabled: true,
    },
  },
};
