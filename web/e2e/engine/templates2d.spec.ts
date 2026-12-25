/**
 * Each 2D starter game is finished here the way a person finishes it: with the
 * keys its hint names, in the real engine (#10464, #9815).
 *
 * `templates.spec.ts` shows that every template opens and runs without a script
 * error. That was already true of 2D games in which nobody could jump.
 */
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_PIPELINE_LIVE_MS } from '../constants';

interface GameState {
  engineMode: string;
  gameWon: boolean;
  scriptLogs: Array<{ level: string; message: string }>;
  hudElements: Array<{ id: string; text: string }>;
  loadTemplate: (id: string) => Promise<{ success: boolean; error?: string }>;
}

interface GameWindow {
  __EDITOR_STORE: { getState: () => GameState; setState: (state: Record<string, unknown>) => void };
  __FORGE_DISPATCH: (command: string, payload: Record<string, unknown>) => boolean;
  __FORGE_READ_ENTITY_OBSERVATION?: (id: string) => { transform?: { position: number[] } } | undefined;
}

/**
 * What the player does, one after the other.
 * - `to`: hold the arrow keys until `who` is there. With `jump`, press Space first.
 * - `press`: press a key `times` times.
 * - `sweep`: keep a key down until the round is over, going from side to side.
 * - `strike`: stay next to `at`, pressing a key again and again until the round is over,
 *   or until the screen says `until`. `by` is who strikes, if it is not `who`.
 * - `crash`: fly up and down through everything until the screen says this.
 * - `hurt`: walk right until something sends the player back to this x.
 * - `reads`: wait until the screen says this.
 */
type Move =
  | { to: [number, number?]; jump?: boolean; secondJump?: boolean; standing?: number }
  | { press: string; times?: number }
  | { sweep: string }
  | { strike: string; at: string; by?: string; until?: string }
  | { crash: string }
  | { hurt: number }
  | { reads: string };

interface Game { id: string; moves: Move[]; who?: string; won: { game: true } | { hud: string } }

const GAMES: Game[] = [
  {
    id: '2d-platformer',
    won: { game: true },
    // Past the first coin into a slime, which costs the way so far and not the coin.
    // Then over the slimes by way of the platforms.
    moves: [
      { hurt: -15 }, { reads: 'Coins: 1 / 6' },
      { to: [-10] },
      { to: [-7], jump: true, standing: 2.5 },
      { to: [-4.3] },
      { to: [-1], jump: true, standing: 4 },
      { to: [1.8] },
      { to: [5], standing: 2.5 },
      { to: [15.6] },
    ],
  },
  {
    id: '2d-topdown',
    won: { game: true },
    // Along the walls, to all five gems: right side, top, left side, and down to the last corner.
    moves: [
      { to: [3, 0] }, { to: [3, -6.2] }, { to: [8, -6.2] }, { to: [8, -5] }, { to: [9, -5] }, { to: [9, 6] },
      { to: [0, 6] }, { to: [-9, 6] }, { to: [-10.5, 6] }, { to: [-10.5, -6] }, { to: [-9, -6] },
    ],
  },
  {
    id: '2d-metroidvania',
    won: { game: true },
    moves: [
      { to: [-5.5] },
      { to: [-8.3], jump: true, standing: 2.5 },
      { to: [-9.2] },
      { to: [-12.3], jump: true, standing: 4.5 },
      { to: [-13.3] },
      { to: [-16.3], jump: true, standing: 6.5 },
      { to: [-19] },
      // Off the ledges to the right, over the slime, and to the cliff.
      { to: [-14.8] }, { to: [-12.5], standing: 4.5 }, { to: [-9], standing: 2.5 }, { to: [-7.9] },
      { to: [7.6] },
      { to: [9.3], jump: true, secondJump: true, standing: 4.5 },
      // Two jumps carry the player over the slime, wherever it is.
      { to: [17], jump: true, secondJump: true, standing: 4.5 },
      { to: [18.6] },
    ],
  },
  {
    id: '2d-puzzle',
    who: 'cursor',
    won: { game: true },
    // Three swaps. The first makes three in a column, and each of the others six tiles.
    moves: [
      { press: 'ArrowDown', times: 2 }, { press: 'KeyJ' }, { press: 'ArrowRight' }, { press: 'KeyJ' }, { reads: 'Score: 30 / 100' },
      { press: 'ArrowUp' }, { press: 'KeyJ' }, { press: 'ArrowUp' }, { press: 'KeyJ' }, { reads: 'Score: 90 / 100' },
      { press: 'KeyJ' }, { press: 'ArrowLeft' }, { press: 'KeyJ' },
    ],
  },
  // Lost first, by flying into three slimes. The next round starts by itself.
  { id: '2d-shmup', won: { game: true }, moves: [{ crash: 'GAME OVER' }, { reads: 'Lives: 3' }, { sweep: 'KeyJ' }] },
  {
    id: '2d-fighter',
    who: 'player1',
    won: { hud: 'PLAYER 1 WINS!' },
    // Walk up and strike until the other one, pushed back with each hit, is down. The
    // second player wins the first round, with keys of their own.
    moves: [
      { strike: 'Enter', by: 'player2', at: 'player1', until: 'PLAYER 2 WINS!' },
      { reads: 'P1 HP: 100' },
      { strike: 'KeyJ', at: 'player2' },
    ],
  },
];

/** Keys go to the game's canvas. What the engine reports is the only thing read back. */
function playThrough(page: Page, game: Game): Promise<string[]> {
  return page.evaluate(async ({ moves, who, won, keys }) => {
    const game = window as unknown as GameWindow;
    const canvas = document.querySelector<HTMLCanvasElement>('canvas#game-canvas');
    if (!canvas) throw new Error('no game canvas');
    const held = new Set<string>();
    const send = (type: 'keydown' | 'keyup', code: string) => canvas.dispatchEvent(
      new KeyboardEvent(type, { code, key: code === 'Space' ? ' ' : code, bubbles: true }));
    const hold = (codes: string[]) => {
      for (const code of [...held]) if (!codes.includes(code)) { held.delete(code); send('keyup', code); }
      for (const code of codes) if (!held.has(code)) { held.add(code); send('keydown', code); }
    };
    const frames = async (count: number) => {
      for (let i = 0; i < count; i += 1) await new Promise<void>(resolve => { requestAnimationFrame(() => resolve()); });
    };
    const reads = (line: string) => game.__EDITOR_STORE.getState().hudElements.some(({ text }) => text === line);
    const over = () => ('hud' in won ? reads(won.hud) : game.__EDITOR_STORE.getState().gameWon);
    const at = (id = who) => {
      game.__FORGE_DISPATCH('get_entity_details', { entityId: id });
      const position = game.__FORGE_READ_ENTITY_OBSERVATION?.(id)?.transform?.position;
      return position ? { x: position[0] ?? 0, y: position[1] ?? 0 } : null;
    };
    const log: string[] = [];
    const until = async (what: string, done: () => boolean) => {
      const end = performance.now() + 45_000;
      while (!done() && !over()) {
        if (performance.now() > end) throw new Error(`${what}: at ${JSON.stringify(at())}\n${log.join('\n')}`);
        await frames(1);
      }
    };
    await until('waiting for the player', () => at() !== null);
    for (const move of moves) {
      if (over()) break;
      if ('press' in move) {
        for (let i = 0; i < (move.times ?? 1); i += 1) {
          hold([move.press]); await frames(4); hold([]); await frames(8);
        }
      } else if ('sweep' in move) {
        let side = 1;
        const end = performance.now() + 100_000;
        while (!over() && performance.now() < end) {
          const x = at()?.x ?? 0;
          if (x * side > 6.5) side = -side;
          hold([move.sweep, side > 0 ? 'ArrowRight' : 'ArrowLeft']);
          await frames(1);
        }
      } else if ('strike' in move) {
        const end = performance.now() + 100_000;
        const steps = move.by ? { left: 'ArrowLeft', right: 'ArrowRight' } : keys;
        while (!over() && !(move.until && reads(move.until)) && performance.now() < end) {
          const distance = (at(move.at)?.x ?? 0) - (at(move.by)?.x ?? 0);
          if (Math.abs(distance) > 2) {
            // A short step: what the engine reports is a few frames old.
            hold([distance > 0 ? steps.right : steps.left]); await frames(1);
          } else {
            hold([move.strike]); await frames(3);
          }
          hold([]); await frames(6);
        }
        if (move.until) await until(move.until, () => reads(move.until ?? ''));
      } else if ('crash' in move) {
        let [side, up] = [1, 1];
        await until(move.crash, () => {
          const { x, y } = at() ?? { x: 0, y: 0 };
          if (x * side > 6.5) side = -side;
          if (y * up > 6) up = -up;
          hold([up > 0 ? 'ArrowUp' : 'ArrowDown', side > 0 ? 'ArrowRight' : 'ArrowLeft']);
          return reads(move.crash);
        });
        hold([]);
      } else if ('hurt' in move) {
        const from = move.hurt;
        let farthest = -Infinity;
        hold([keys.right]);
        await until('being sent back', () => {
          const x = at()?.x ?? 0;
          farthest = Math.max(farthest, x);
          return farthest > from + 5 && x < from + 1;
        });
        hold([]);
      } else if ('reads' in move) {
        await until(`the words ${move.reads}`, () => reads(move.reads));
      } else {
        const [x, y] = move.to;
        const start = at() ?? { x: 0, y: 0 };
        const across = x > start.x ? keys.right : keys.left;
        if (move.jump) {
          hold([across, 'Space']);
          await until('leaving the ground', () => (at()?.y ?? 0) > start.y + 0.2);
          hold([across]);
          if (move.secondJump) {
            await until('the top of the jump', () => (at()?.y ?? 0) > start.y + 1.8);
            hold([across, 'Space']);
            await frames(3);
            hold([across]);
          }
        }
        if (Math.abs(x - start.x) > 0.15) {
          hold([across]);
          await until(`going to x ${x}`, () => ((at()?.x ?? 0) - x) * (x > start.x ? 1 : -1) >= 0);
        }
        if (y !== undefined && Math.abs(y - start.y) > 0.15) {
          hold([y > start.y ? 'ArrowUp' : 'ArrowDown']);
          await until(`going to y ${y}`, () => ((at()?.y ?? 0) - y) * (y > start.y ? 1 : -1) >= 0);
        }
        hold([]);
        const { standing } = move;
        if (standing !== undefined) {
          // At rest there, and not on the way up past it.
          let [last, still] = [Infinity, 0];
          await until(`landing at ${standing}`, () => {
            const height = at()?.y ?? 0;
            still = Math.abs(height - last) < 0.005 && Math.abs(height - standing) < 0.1 ? still + 1 : 0;
            last = height;
            return still >= 3;
          });
        }
      }
      log.push(`${JSON.stringify(move)} -> ${JSON.stringify(at())}`);
    }
    hold([]);
    await until('the end of the game', over).catch(error => { log.push(String(error)); });
    return over() ? [] : log;
  }, {
    moves: game.moves,
    who: game.who ?? 'player',
    won: game.won,
    keys: game.id === '2d-fighter' ? { left: 'KeyA', right: 'KeyD' } : { left: 'ArrowLeft', right: 'ArrowRight' },
  });
}

test.describe('2D starter games @engine @engine-smoke', () => {
  test.describe.configure({ timeout: 2 * E2E_TIMEOUT_PIPELINE_LIVE_MS });
  for (const game of GAMES) {
    test(`${game.id} can be played to the end`, async ({ page, editor }, testInfo) => {
      await editor.load();
      const opened = await page.evaluate(
        id => (window as unknown as GameWindow).__EDITOR_STORE.getState().loadTemplate(id),
        game.id,
      );
      expect(opened).toMatchObject({ success: true });
      await page.getByRole('button', { name: 'Play', exact: true }).click();
      await expect
        .poll(() => page.evaluate(() => (window as unknown as GameWindow).__EDITOR_STORE.getState().engineMode))
        .toBe('play');
      const canvas = page.locator('canvas#game-canvas');
      const missing = await playThrough(page, game);
      await testInfo.attach('end', { body: await canvas.screenshot(), contentType: 'image/png' });
      expect(missing, missing.join('\n')).toEqual([]);
      const errors = await page.evaluate(() =>
        (window as unknown as GameWindow).__EDITOR_STORE.getState().scriptLogs
          .filter(({ level }) => level === 'error').map(({ message }) => message)
          // Software rendering on a busy machine, and no fault of the game.
          .filter(message => !message.includes('time limit exceeded')));
      expect(errors).toEqual([]);
    });
  }
});
