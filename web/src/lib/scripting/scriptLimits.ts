/**
 * How much a game's scripts may ask for in one frame. The worker keeps to these limits, and
 * the main thread enforces them again, because a script that escapes the worker's sandbox
 * can post any message it likes.
 */

/** The source of one script. */
export const MAX_SCRIPT_SOURCE_BYTES = 512 * 1024;
/** Engine commands, for all scripts together. */
export const MAX_COMMANDS_PER_FRAME = 100;
/**
 * Messages of every kind from the worker. Far more than a script needs: each call of
 * `forge.log` is one, and commands come together in one.
 */
export const MAX_MESSAGES_PER_FRAME = 1000;
/** Dialogues that scripts may start. Each can run thousands of actions. */
export const MAX_DIALOGUE_STARTS_PER_FRAME = 10;
/** All `forge.dialogue` messages, those included. */
export const MAX_DIALOGUE_MESSAGES_PER_FRAME = 100;

/** A worker this many ticks behind gets no further credit for them. */
const MAX_WAITING_TICKS = 30;
/** The same for the work that dialogue calls cause, where a whole frame's worth is slow. */
export const MAX_WAITING_TICKS_OF_WORK = 4;

/** What the main thread still accepts from the worker. */
export interface FrameAllowance {
  /** A tick was sent to the worker. */
  tick: () => void;
  /** The worker says that it finished one. */
  tickDone: () => void;
  /** How much `take` would still allow. */
  left: () => number;
  /** Take up to `count`. Returns how many are allowed: none for a count that is not a number above zero. */
  take: (count: number) => number;
}

/**
 * Allows `perFrame` for each tick sent. A slow worker answers several ticks at once, so
 * what those were allowed is kept until it has finished them. An idle one saves up nothing
 * beyond the next frame.
 */
export function createFrameAllowance(perFrame: number, maxWaiting = MAX_WAITING_TICKS): FrameAllowance {
  let left = perFrame;
  let waiting = 0;
  return {
    tick: () => {
      waiting = Math.min(waiting + 1, maxWaiting);
      left = Math.min(left + perFrame, perFrame * (waiting + 1));
    },
    tickDone: () => { waiting = Math.max(waiting - 1, 0); },
    left: () => left,
    take: (count) => {
      const allowed = Number.isFinite(count) && count > 0 ? Math.min(Math.floor(count), left) : 0;
      left -= allowed;
      return allowed;
    },
  };
}
