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
 * Messages of every kind from the worker. Counted from one answer to the next, in the order
 * the worker sent them, so it does not matter how fast a browser hands them over: WebKit
 * takes a second for what Chromium does in ten milliseconds. Far more than a script needs: each call of
 * `forge.log` is one, and commands come together in one.
 */
export const MAX_MESSAGES_PER_FRAME = 1000;
/**
 * Messages over that limit before the scripts are ended. Dropping them is not enough: a
 * script that posts without end fills the memory and leaves the page no time for anything
 * else. Each answered frame forgives as many as it allows, so one frame that went too far, or a
 * script that is always a little over, goes on.
 */
export const MAX_DROPPED_MESSAGES = 10_000;
/**
 * Fewer than the limit can still be more than the browser hands over, and what waits then
 * fills the memory. Scripts that send more than this for a frame may not be late with it.
 */
export const MANY_MESSAGES = 100;
/**
 * Characters of `forge.state` that the scripts send for the screens. The worker keeps what is
 * more for the next frame, so only a script that escaped it goes over.
 */
export const MAX_STATE_SIZE_PER_FRAME = 50_000;
/** Dialogues that scripts may start. Each can run thousands of actions. */
export const MAX_DIALOGUE_STARTS_PER_FRAME = 10;
/** All `forge.dialogue` messages, those included. */
export const MAX_DIALOGUE_MESSAGES_PER_FRAME = 100;

/**
 * How much work one `processCurrentNode` walk (`dialogueStore.ts`) may do, on top of the hop cap, which lets
 * each hop be as large as the tree makes it.
 *
 * Every action, every condition (nested ones too), every item looked at or copied, and
 * every 100 characters of text that is compared or used as a name is one step. All of them take
 * well under a microsecond, so a walk ends in a fraction of a second. **Anything new that a walk can
 * repeat has to be paid for with `spend`, or take the same time for every tree.**
 */
export const MAX_DIALOGUE_WORK = 1_000_000;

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

/**
 * The longest frame that a script hears of, in seconds. Scripts multiply by it, and one that
 * eases towards a place by `distance * 10 * dt` goes past it in a longer frame, further each
 * time, until the engine refuses the position (#10781). The time in the game stays real.
 */
export const MAX_SCRIPT_FRAME_SECONDS = 0.1;
