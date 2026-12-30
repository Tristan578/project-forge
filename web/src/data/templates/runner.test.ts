/** @vitest-environment node */
import { describe, expect, it, vi } from 'vitest';
import { RUNNER_TEMPLATE } from './runner';

type Position = [number, number, number];

/** The player's script against an engine that, as the real one, keeps the last move of a frame. */
function run(frameSeconds: number, frames: number): { track: Position[] } {
  let position: Position = [0, 1, 0];
  let next = position;
  let pressed: string | null = null;
  const forge = {
    getTransform: () => ({ position }),
    translate: (_id: string, x: number, y: number, z: number) => { next = [position[0] + x, position[1] + y, position[2] + z]; },
    input: { justPressed: (action: string) => action === pressed },
    physics: { applyImpulse: () => {} },
    state: { get: () => undefined, set: () => {} },
  };
  const onUpdate = new Function('forge', 'entityId', `${RUNNER_TEMPLATE.scripts.player.source}\nreturn onUpdate;`)(forge, 'player') as (dt: number) => void;
  const track: Position[] = [];
  for (let i = 0; i < frames; i += 1) {
    pressed = i === 1 ? 'move_left' : null;
    onUpdate(frameSeconds);
    position = next;
    track.push(position);
  }
  return { track };
}

describe('Endless Runner', () => {
  // At a second for each frame, x grew ninefold in each until the engine refused it (#10781).
  it.each([1 / 60, 0.15, 0.25, 1])('reaches the next lane and stays in it with frames of %s s', (seconds) => {
    const { track } = run(seconds, 120);
    for (const [x] of track) {
      expect(x).toBeLessThanOrEqual(0);
      expect(x).toBeGreaterThanOrEqual(-2);
    }
    expect(track.at(-1)![0]).toBeCloseTo(-2, 1);
  });

  it('goes on running while it changes lanes', () => {
    const { track } = run(1 / 60, 30);
    track.reduce((before, now) => {
      expect(now[2]).toBeLessThan(before[2]);
      return now;
    });
  });
});

/** Both scripts, with the objects of the scene. As in the engine, a move is seen in the next frame. */
function play() {
  const objects = new Map(RUNNER_TEMPLATE.sceneData.entities.map(({ entityId, entityName, transform }) =>
    [entityId, { name: entityName, position: [...transform.translation] as Position, size: transform.scale }]));
  const moves = new Map<string, Position>();
  const state = new Map<string, unknown>();
  const texts = new Map<string, string>();
  let pressed: string | null = null;
  let hit: (other: string) => void = () => {};
  const restart = vi.fn();
  const forge = {
    getTransform: (id: string) => objects.get(id) ?? null,
    translate: (id: string, x: number, y: number, z: number) => {
      const from = objects.get(id)!.position;
      moves.set(id, [from[0] + x, from[1] + y, from[2] + z]);
    },
    setPosition: (id: string, ...position: Position) => { moves.set(id, position); },
    input: { justPressed: (action: string) => action === pressed },
    physics: { applyImpulse: () => {}, onCollisionEnter: (_id: string, callback: typeof hit) => { hit = callback; } },
    state: { get: (key: string) => state.get(key), set: (key: string, value: unknown) => { state.set(key, value); } },
    ui: { showText: (id: string, text: string) => { texts.set(id, text); }, updateText: (id: string, text: string) => { texts.set(id, text); } },
    scene: {
      restart,
      getEntityName: (id: string) => objects.get(id)?.name ?? null,
      findByName: (name: string) => [...objects].filter(([, object]) => object.name.includes(name)).map(([id]) => id),
      getEntities: () => [...objects].map(([id, { name, position }]) => ({ id, name, position })),
    },
  };
  const scripts = ['player', 'game_manager'].map((id) => new Function('forge', 'entityId',
    `${RUNNER_TEMPLATE.scripts[id].source}\nreturn { onStart: typeof onStart === 'function' ? onStart : () => {}, onUpdate };`)(forge, id) as { onStart: () => void; onUpdate: (dt: number) => void });
  scripts.forEach(({ onStart }) => onStart());
  return {
    texts, restart,
    hit: (id: string) => hit(id),
    at: (id: string) => objects.get(id)!,
    named: (name: string) => [...objects.values()].filter((object) => object.name.startsWith(name)),
    frame: (action: string | null = null) => {
      pressed = action;
      scripts.forEach(({ onUpdate }) => onUpdate(1 / 30));
      for (const [id, position] of moves) objects.get(id)!.position = position;
      moves.clear();
    },
  };
}

describe('Endless Runner, played (#10718)', () => {
  it('has a track, walls and something to dodge and to collect for as long as it runs', () => {
    const game = play();
    while (game.at('player').position[2] > -500) {
      game.frame();
      const here = game.at('player').position[2];
      for (const id of ['track', 'wall_l', 'wall_r']) {
        const { position, size } = game.at(id);
        expect(position[2] + size[2] / 2).toBeGreaterThan(here);
        expect(position[2] - size[2] / 2).toBeLessThan(here - 60);
      }
      for (const kind of ['Obstacle_', 'Coin_']) {
        expect(game.named(kind).some(({ position }) => position[2] < here && position[2] > here - 40)).toBe(true);
      }
    }
    expect(game.texts.get('distance')).toBe('Distance: 500m');
  });

  it('counts each coin, which goes ahead on the track', () => {
    const game = play();
    game.hit('coin_01');
    game.frame();
    game.hit('coin_02');
    game.frame();
    expect(game.texts.get('score')).toBe('Score: 22');
    expect(game.at('coin_01').position).toEqual([-2, 1.5, -105]);
  });

  it('ends at an obstacle, and starts again with the jump key', () => {
    const game = play();
    game.frame();
    game.hit('obstacle_01');
    game.frame('jump');
    const stopped = game.at('player').position;
    game.frame();
    expect(game.texts.get('gameover')).toBe('GAME OVER');
    expect(game.at('player').position).toEqual(stopped);
    expect(game.restart).not.toHaveBeenCalled();
    game.frame('jump');
    expect(game.restart).toHaveBeenCalledTimes(1);
  });
});
