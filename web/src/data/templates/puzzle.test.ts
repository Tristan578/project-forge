import { describe, expect, it } from 'vitest';
import { PUZZLE_TEMPLATE } from './puzzle';

type Position = [number, number, number];
interface Script { onStart?: () => void; onUpdate?: (dt: number) => void }

const PLATES = ['plate_01', 'plate_02', 'plate_03'];
/** The block that lies in line with each plate. */
const BLOCKS = ['block_01', 'block_02', 'block_03'];

/** Runs the scripts of the room without an engine. */
function openRoom() {
  const positions: Record<string, Position> = Object.fromEntries(
    PUZZLE_TEMPLATE.sceneData.entities.map(({ entityId, transform }) => [entityId, [...transform.translation] as Position]),
  );
  const state = new Map<string, unknown>();
  let isEPressed = false;
  let groundMoves = 0;
  const forge = {
    getTransform: (id: string) => (positions[id] ? { position: positions[id] } : null),
    setPosition: (id: string, ...to: Position) => {
      if (id === 'player') {
        const [x, y, z] = positions.player;
        // The engine moves whatever is in the way of a player on the ground.
        if (x !== to[0] || z !== to[2]) groundMoves += y < 3 || to[1] < 3 ? 1 : 0;
      }
      positions[id] = to;
    },
    setColor: () => {},
    state: { get: (key: string) => state.get(key), set: (key: string, value: unknown) => { state.set(key, value); } },
    input: { isPressed: (action: string) => action === 'interact' && isEPressed },
    ui: { showText: () => {} },
  };
  const scripts = [...PLATES, 'door', 'game_manager'].map((id) => new Function(
    'forge', 'entityId',
    `${PUZZLE_TEMPLATE.scripts[id].source}
return { onStart: typeof onStart === "function" ? onStart : undefined, onUpdate };`,
  )(forge, id) as Script);
  scripts.forEach(({ onStart }) => onStart?.());
  // The order of the scripts must not matter, so everything gets a second frame.
  const run = () => { for (let i = 0; i < 2; i += 1) scripts.forEach(({ onUpdate }) => onUpdate?.(1 / 60)); };
  return {
    positions,
    run,
    push: (block: string, plate: string) => {
      const [x, , z] = positions[plate];
      positions[block] = [x + 0.2, 0.5, z - 0.2];
      run();
    },
    pressE: () => { isEPressed = true; run(); isEPressed = false; for (let i = 0; i < 10; i += 1) run(); },
    groundMoves: () => groundMoves,
    isDoorOpen: () => positions.door[1] < 0,
  };
}

describe('Block Puzzle (#10670)', () => {
  it('keeps the door shut until a block is on each plate', () => {
    const room = openRoom();
    room.run();
    expect(room.isDoorOpen()).toBe(false);
    room.push(BLOCKS[0], PLATES[0]);
    room.push(BLOCKS[1], PLATES[1]);
    expect(room.isDoorOpen()).toBe(false);
    room.push(BLOCKS[2], PLATES[2]);
    expect(room.isDoorOpen()).toBe(true);
  });

  it('does not count a block beside its plate', () => {
    const room = openRoom();
    room.push(BLOCKS[0], PLATES[0]);
    room.push(BLOCKS[1], PLATES[1]);
    const [x, , z] = room.positions[PLATES[2]];
    room.positions[BLOCKS[2]] = [x + 0.6, 0.5, z];
    room.run();
    expect(room.isDoorOpen()).toBe(false);
  });

  it('puts back the player and the loose blocks with E, and keeps the ones on a plate', () => {
    const room = openRoom();
    const start = structuredClone(room.positions);
    room.push(BLOCKS[0], PLATES[0]);
    room.positions[BLOCKS[1]] = [-5, 0.5, 5];
    room.positions.player = [5, 1, -5];
    room.pressE();
    expect(room.positions[BLOCKS[1]]).toEqual(start[BLOCKS[1]]);
    expect(room.positions.player).toEqual(start.player);
    expect(room.groundMoves()).toBe(0);
    const [x, , z] = start[PLATES[0]];
    expect(room.positions[BLOCKS[0]]).toEqual([x, 0.5, z]);
  });

  it('holds a block that was still sliding, until the player is there to push it', () => {
    const room = openRoom();
    const [x, y, z] = room.positions[BLOCKS[0]];
    room.pressE();
    room.positions[BLOCKS[0]] = [x + 0.1, y, z];
    room.run();
    expect(room.positions[BLOCKS[0]]).toEqual([x, y, z]);
    room.positions.player = [x - 0.8, 1, z];
    room.run();
    room.positions[BLOCKS[0]] = [x + 0.1, y, z];
    room.run();
    expect(room.positions[BLOCKS[0]]).toEqual([x + 0.1, y, z]);
  });
});
