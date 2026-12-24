/**
 * What `forge.game.onWin` promises, for every place that runs scripts (#10634).
 *
 * The editor and the player of published games each connect the engine and the script
 * worker in their own way. This is the test for each of them, so that a win counts the same
 * in both. So far only the editor runs it.
 */
import { expect, it } from 'vitest';

export interface WinHarness {
  /** The engine reports a win, such as a win condition that was met. */
  engineWins: () => void;
  /** A script called `forge.game.win()`. */
  scriptWins: () => void;
  /** Stop the game and play it again. */
  playAgain: () => void | Promise<void>;
  /** How often the script worker of the current game was told to run `onWin`. */
  timesHeard: () => number;
}

export function winsOncePerGame(startGame: () => WinHarness | Promise<WinHarness>): void {
  it.each([
    ['a script and then the engine', ['scriptWins', 'engineWins']],
    ['the engine and then a script', ['engineWins', 'scriptWins']],
    ['the engine twice', ['engineWins', 'engineWins']],
    ['a script twice', ['scriptWins', 'scriptWins']],
  ] as const)('runs onWin once when %s win', async (_who, wins) => {
    const game = await startGame();
    expect(game.timesHeard()).toBe(0);
    for (const win of wins) game[win]();
    expect(game.timesHeard()).toBe(1);
  });

  it.each(['engineWins', 'scriptWins'] as const)('runs onWin again in the next game (%s)', async (win) => {
    const game = await startGame();
    game.scriptWins();
    await game.playAgain();
    expect(game.timesHeard()).toBe(0);
    game[win]();
    expect(game.timesHeard()).toBe(1);
  });
}
